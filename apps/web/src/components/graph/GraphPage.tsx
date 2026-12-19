import { useAtomValue } from "@effect/atom-react";
import { useLocation, useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { useFactoryLineup } from "../../hooks/useFactoryRoster";
import { useTaskPages } from "../../hooks/useTaskPages";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  graphIndex,
  mergeTaskPages,
  type GraphIndex,
} from "@t3tools/client-runtime/state/task-graph";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type FactoryGraphResponse,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { LoaderCircleIcon, XIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { readComposerDraftPrompt, useComposerDraftStore } from "../../composerDraftStore";
import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { AstraGraphView } from "./astra/AstraGraphView";
import { GraphSearchContext, type GraphCommands } from "./GraphControls";
import { toggleTaskGraph } from "./navigation";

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
          : gt`Refresh Factory before trying again.`,
      });
    }
    return null;
  };
  return { environmentId, busy, readOnly, submit };
}

/** The one Factory toolbar. It is also the window's drag area in the desktop app. */
function GraphBar({ children }: { children: React.ReactNode }) {
  return (
    <WorkspacePageHeader
      electron={isElectron}
      data-graph-toolbar=""
      className="@container/bar gap-2 border-b border-border/70"
    >
      <h1 className="sr-only">
        <T>Factory</T>
      </h1>
      {children}
    </WorkspacePageHeader>
  );
}

export function GraphPage() {
  const search = useSearch({ from: "/_chat/graph" });
  // The route validator predates task links. Read the public alias before falling back to node.
  const task = useLocation({
    select: (location) => new URLSearchParams(location.searchStr).get("task"),
  });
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
          selected={task && /^[a-zA-Z0-9_-]{1,128}$/.test(task) ? task : (search.node ?? null)}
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
      search: (previous) => ({ ...previous, env, node, task: undefined }),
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
            aria-label={gt`Close Factory`}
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
            <T>Connect to a server with Check-In to view Factory.</T>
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

function PagedGraph({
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
  const { environmentId } = data;
  const commands = useGraphCommands(environmentId, readOnly, onRefresh);
  const lineup = useFactoryLineup();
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
  // Summary rows can carry the turn count without the thread references.
  const needsDetail =
    !!selected &&
    (!initial ||
      initial.detailLoaded === false ||
      (initial.turnsTotal ?? 0) > (initial.turns?.length ?? 0));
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
      <AstraGraphView
        data={graph}
        index={memoGraphIndex(graph)}
        commands={commands}
        lineup={lineup}
        readOnly={readOnly}
        onPick={onPick}
        onOpenChat={openChat}
        onOpenManager={openManager}
        onClose={onClose}
        selected={!initial && !detail.data ? null : selected}
      />
      {needsDetail && !detail.data ? (
        <div role="status" className="flex shrink-0 items-center justify-center gap-2 p-2 text-xs">
          {detail.error ?? gt`Loading tasks…`}
          {detail.error && <Button size="xs" onClick={detail.refresh}>{gt`Retry`}</Button>}
          <Button size="xs" variant="ghost" onClick={() => onPick()}>{gt`Dismiss`}</Button>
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
