import { useAtomValue } from "@effect/atom-react";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { rosterHasOpenSlot, taskRosterKey } from "@t3tools/client-runtime/state/focus";
import { useFactoryLineup } from "../../hooks/useFactoryRoster";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  domainCounts,
  factoryClusters,
  graphIndex,
  mergeTaskPages,
  initialGraphFilter,
  nestedSubtasks,
  revealFilter,
  taskBand,
  taskDomainLabel,
  visibleTask,
  type GraphFilter,
  type GraphIndex,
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
  MessagesSquareIcon,
  PlusIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { readComposerDraftPrompt, useComposerDraftStore } from "../../composerDraftStore";
import { isElectron } from "../../env";
import { cn, randomUUID } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SidebarInset } from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ClusterDot, GraphCanvas, type CardLineup } from "./GraphCanvas";
import { LineupTray } from "./LineupTray";
import { AstraGraphView } from "./astra/AstraGraphView";
import { FableGraphView } from "./fable/FableGraphView";
import { OriginalPlusGraphView } from "./originalPlus/OriginalPlusGraphView";
import { useTaskPages } from "../../hooks/useTaskPages";
import {
  GraphSearchContext,
  GraphSearch,
  TaskDialog,
  type Creation,
  type GraphCommands,
} from "./GraphControls";
import { GraphSkinSelect } from "./GraphSkinSelect";
import {
  readStoredGraphSkin,
  writeStoredGraphSkin,
  type GraphSkinId,
  type GraphSkinProps,
} from "./graphSkin";
import { toggleTaskGraph } from "./navigation";
import { TaskInspector } from "./TaskInspector";
import { useClusterLink } from "./useClusterLink";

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
        <span className="@max-3xl/bar:sr-only">{gt`Intake (${{ count: data.intakeCount }})`}</span>
        {data.intakeCount ? (
          <span aria-hidden className="hidden text-xs tabular-nums @max-3xl/bar:inline">
            {data.intakeCount}
          </span>
        ) : null}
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

function useGraphCommands(
  environmentId: EnvironmentId,
  readOnly: boolean,
  onConflict?: () => void,
): GraphCommands {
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
      if (isFocusRequestError(failure) && failure.status === 409) onConflict?.();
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

/** The one toolbar row of the Graph. It is also the window's drag area in the desktop app. */
function GraphBar({ children }: { children: React.ReactNode }) {
  return (
    <WorkspacePageHeader
      electron={isElectron}
      data-graph-toolbar=""
      className="@container/bar gap-2 border-b border-border/70"
    >
      <h1 className="sr-only">
        <T>Graph</T>
      </h1>
      {children}
    </WorkspacePageHeader>
  );
}

export function GraphPage() {
  const search = useSearch({ from: "/_chat/graph" });
  const preferred = useAtomValue(defaultGraphEnvironmentAtom);
  const servers = useAtomValue(focusEnvironment.servers);
  const environmentId = search.env
    ? (servers.find((s) => s.environmentId === search.env)?.environmentId ?? null)
    : preferred;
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
          selected={search.node ?? null}
        />
      </div>
    </SidebarInset>
  );
}

function GraphSession({
  environmentId,
  selected,
}: {
  environmentId: EnvironmentId | null;
  selected: string | null;
}) {
  const gt = useGT();
  const router = useRouter();
  const navigate = useNavigate();
  const select = (env: EnvironmentId, node?: string) =>
    void navigate({
      to: "/graph",
      // The cluster in the link stays while tasks are picked inside it.
      search: (previous) => ({ ...previous, env, node }),
      replace: true,
      state: (prev) => ({ ...prev, graphReturnOnEscape: false }),
    });
  const result = useEnvironmentQuery(
    environmentId ? focusEnvironment.graph({ environmentId }) : null,
  );
  const data = result.data;
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const connected = useConnectedEnvironmentIds();
  const leave = () => void toggleTaskGraph(router);
  if (!environmentId || !data)
    return (
      <>
        <GraphBar>
          <span className="flex-1" />
          <Button
            variant="ghost-muted"
            size="icon-sm"
            className="[-webkit-app-region:no-drag]"
            aria-label={gt`Close graph`}
            onClick={leave}
          >
            <XIcon />
          </Button>
        </GraphBar>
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
    <PagedGraph
      data={data}
      readOnly={
        !operate || !connected.includes(environmentId) || data.sources.checkin.status !== "fresh"
      }
      selected={selected}
      onPick={(node) => select(environmentId, node)}
      onRefresh={result.refresh}
      onClose={leave}
    />
  );
}

const graphIndexCache = new WeakMap<FactoryGraphResponse, GraphIndex>();

function memoGraphIndex(data: FactoryGraphResponse): GraphIndex {
  const cached = graphIndexCache.get(data);
  if (cached) return cached;
  const built = graphIndex(data);
  graphIndexCache.set(data, built);
  return built;
}

function PagedGraph(props: Parameters<typeof LoadedGraph>[0]) {
  const gt = useGT();
  const { data, selected } = props;
  const { environmentId } = data;
  const [q, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  const openPage = useTaskPages(
    { environmentId, status: "open", limit: 100 },
    open ? (data.openCursor ?? "") : null,
  );
  const donePage = useTaskPages(
    { environmentId, status: "done", limit: 100 },
    done ? (data.completedCursor ?? "") : null,
  );
  const results = useTaskPages({ environmentId, q, status: "all" }, q ? "" : null);
  const initial = selected ? memoGraphIndex(data).tasks.get(selected) : null;
  const needsDetail = !!selected && (!initial || initial.detailLoaded === false);
  const detail = useEnvironmentQuery(
    needsDetail && selected
      ? focusEnvironment.getTask({ environmentId, input: { environmentId, nodeId: selected } })
      : null,
  );
  // oxlint-disable-next-line t3code/no-manual-memo -- Keep the graph index stable during inspector-only changes.
  const graph = useMemo(
    () =>
      mergeTaskPages(data, [...openPage.items, ...donePage.items, ...results.items], detail.data),
    [data, openPage.items, donePage.items, results.items, detail.data],
  );
  const controls = (
    label: string,
    total: number | undefined,
    page: ReturnType<typeof useTaskPages>,
    start?: () => void,
  ) => (
    <div className="flex shrink-0 items-center gap-1.5">
      <span>
        {label} {total}
      </span>
      {page.error ? (
        <Button size="xs" variant="ghost" onClick={page.retry}>{gt`Retry`}</Button>
      ) : start || page.more || page.loading ? (
        <Button
          size="xs"
          variant="outline"
          disabled={page.loading}
          onClick={start ?? page.more ?? undefined}
        >
          {page.loading ? gt`Loading` : gt`Load more`}
        </Button>
      ) : null}
    </div>
  );
  return (
    <GraphSearchContext.Provider value={setQuery}>
      <LoadedGraph
        {...props}
        data={graph}
        selected={needsDetail && !detail.data ? null : selected}
      />
      {needsDetail && !detail.data ? (
        <div role="status" className="flex shrink-0 items-center justify-center gap-2 p-2 text-xs">
          {detail.error ?? gt`Loading tasks…`}
          {detail.error && <Button size="xs" onClick={detail.refresh}>{gt`Retry`}</Button>}
          <Button size="xs" variant="ghost" onClick={() => props.onPick()}>{gt`Dismiss`}</Button>
        </div>
      ) : null}
      {q ||
      data.openTotal !== undefined ||
      data.completedTotal !== undefined ||
      data.openCursor ||
      data.completedCursor ? (
        <div
          data-graph-pages=""
          className="flex shrink-0 items-center justify-center gap-4 overflow-x-auto border-t border-border px-2 py-1 text-xs text-muted-foreground tabular-nums"
        >
          {q ? (
            controls(gt`Search results`, results.total, results)
          ) : (
            <>
              {controls(
                gt`Open`,
                data.openTotal ?? data.nodes.length,
                openPage,
                !open && (data.openCursor || (data.openTotal ?? 0) > data.nodes.length)
                  ? () => setOpen(true)
                  : undefined,
              )}
              {controls(
                gt`Done`,
                data.completedTotal ?? data.completedNodes.length,
                donePage,
                !done &&
                  (data.completedCursor || (data.completedTotal ?? 0) > data.completedNodes.length)
                  ? () => setDone(true)
                  : undefined,
              )}
            </>
          )}
        </div>
      ) : null}
    </GraphSearchContext.Provider>
  );
}

function LoadedGraph({
  data,
  selected,
  readOnly,
  onPick,
  onRefresh,
  onClose,
}: {
  data: FactoryGraphResponse;
  selected: string | null;
  readOnly: boolean;
  onPick: (node?: string) => void;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const m = useMessages();
  const { environmentId } = data;
  const commands = useGraphCommands(environmentId, readOnly, onRefresh);
  const lineup = useFactoryLineup();
  const [filter, setFilter] = useState<GraphFilter>(initialGraphFilter);
  const [creation, setCreation] = useState<Creation | null>(null);
  const [skin, setSkin] = useState<GraphSkinId>(readStoredGraphSkin);
  useClusterLink(filter, setFilter, skin === "original");
  const selectSkin = (next: GraphSkinId) => {
    setSkin(next);
    writeStoredGraphSkin(next);
  };
  // An empty lineup slot is waiting for a card. Cards that can take it say "Lock in".
  const [picking, setPicking] = useState(false);
  const index = memoGraphIndex(data);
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
  // The Factory Manager is one long-lived chat. Reuse the latest open one, or start a fresh chat.
  const openManager = () => {
    if (router.state.location.pathname !== "/graph") return;
    const manager = appAtomRegistry
      .get(environmentThreadShells.threadShellsAtom)
      .filter((t) => !t.archivedAt && t.title.toLowerCase().includes("factory manager"))
      .toSorted(
        (a, b) =>
          Number(b.environmentId === environmentId) - Number(a.environmentId === environmentId) ||
          b.updatedAt.localeCompare(a.updatedAt),
      )[0];
    if (manager)
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: manager.environmentId, threadId: manager.id },
      });
    else void router.navigate({ to: "/" });
  };
  if (skin === "originalPlus" || skin === "fable" || skin === "astra") {
    const props: GraphSkinProps = {
      data,
      index,
      selected,
      readOnly,
      commands,
      lineup,
      onPick: (id) => (id ? pick(id) : onPick()),
      onOpenChat: openChat,
      onOpenManager: openManager,
      onClose,
      skin,
      onSelectSkin: selectSkin,
    };
    if (skin === "originalPlus") return <OriginalPlusGraphView {...props} />;
    return skin === "fable" ? <FableGraphView {...props} /> : <AstraGraphView {...props} />;
  }
  const nesting = nestedSubtasks(index, filter);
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
      task.kind === "errand" ||
      task.kind === "incident" ||
      task.owner !== data.primaryOwner
    )
      return null;
    const key = taskRosterKey(task.id);
    const state = lineup.roster.keys.has(key) ? "in" : "off";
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
                if (band === "parked") {
                  void commands.submit({
                    environmentId,
                    nodeId: task.id,
                    ...(typeof task.revision === "number"
                      ? { expectedRevision: task.revision }
                      : {}),
                    action: "unpark",
                  });
                }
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
      <GraphBar>
        <div className="flex min-w-0 shrink items-center gap-1.5 overflow-x-auto [-webkit-app-region:no-drag] [scrollbar-width:none]">
          <ToggleGroup
            className="mr-0.5 shrink-0"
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
          <Toggle
            variant="pill"
            size="xs"
            className="shrink-0"
            pressed={filter.allOwners}
            onPressedChange={(allOwners) => changeFilter({ ...filter, allOwners })}
          >
            {filter.allOwners ? <CheckIcon /> : null}
            <T>All owners</T>
          </Toggle>
          <Toggle
            variant="pill"
            size="xs"
            className="shrink-0"
            pressed={filter.includeParked}
            onPressedChange={(includeParked) => changeFilter({ ...filter, includeParked })}
          >
            {filter.includeParked ? <CheckIcon /> : null}
            <T>Include parked</T>
          </Toggle>
        </div>
        {/* The gap between the two groups stays draggable in the desktop app. */}
        <span className="min-w-2 flex-1" />
        <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
          {commands.busy ? (
            <LoaderCircleIcon
              aria-label={gt`Saving…`}
              className="size-3.5 shrink-0 text-muted-foreground motion-safe:animate-spin"
            />
          ) : null}
          {readOnly ? (
            <span className="rounded-full bg-foreground/6 px-2 py-0.5 text-2xs font-medium whitespace-nowrap text-muted-foreground @max-xl/bar:hidden">
              <T>Read only</T>
            </span>
          ) : null}
          <Intake data={data} commands={commands} onPick={pick} />
          <Button
            size="sm"
            variant="outline"
            data-graph-manager=""
            title={gt`Open the Factory Manager chat`}
            onClick={openManager}
          >
            <MessagesSquareIcon />
            <span className="@max-3xl/bar:sr-only">
              <T>Manager</T>
            </span>
          </Button>
          {!commands.readOnly ? (
            <Button
              size="sm"
              disabled={commands.busy}
              onClick={() => setCreation({ kind: "create", domain: filter.domainScope })}
            >
              <PlusIcon />
              {/* The first label to give way, so the filters stay whole beside a narrow sidebar. */}
              <span className="@max-5xl/bar:sr-only">
                <T>New task</T>
              </span>
            </Button>
          ) : null}
          <GraphSkinSelect skin={skin} onSelectSkin={selectSkin} />
          <Button
            variant="ghost-muted"
            size="icon-sm"
            aria-label={gt`Close graph`}
            onClick={onClose}
          >
            <XIcon />
          </Button>
        </div>
      </GraphBar>
      <div className="@container/graph relative flex min-h-0 flex-1">
        <div className={cn("flex min-w-0 flex-1 flex-col", node && "invisible @3xl/graph:visible")}>
          {clusters.length ? (
            <div
              role="group"
              aria-label={gt`Factory cluster`}
              data-graph-clusters=""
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
                    data-graph-cluster={name}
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
            onClose={(reason) => {
              if (reason === "escape" && router.state.location.state.graphReturnOnEscape) {
                void toggleTaskGraph(router);
              } else onPick();
            }}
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
