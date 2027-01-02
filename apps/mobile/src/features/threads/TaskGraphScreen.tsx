// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import {
  StackActions,
  useNavigation,
  usePreventRemove,
  type StaticScreenProps,
} from "@react-navigation/native";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { taskNeighbors } from "@t3tools/client-runtime/state/factory-agent-graph";
import { fleetMessReports } from "@t3tools/client-runtime/state/factory-board";
import { factorySlice, type FactorySlice } from "@t3tools/client-runtime/state/factory-overview";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import { focusTime, taskRosterKey } from "@t3tools/client-runtime/state/focus";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  dependencyWaitLabel,
  domainCounts,
  getCachedGraphIndex,
  isDependencyWaitingTask,
  mergeTaskPages,
  needsTaskDetail,
  graphSubject,
  initialGraphFilter,
  landmark,
  leverageLabel,
  linkedFactoryLabel,
  linkedFactoryProgress,
  listTask,
  matchTaskProject,
  parentChat,
  phaseLabel,
  revealFilter,
  taskBand,
  teammate,
  taskPriorities,
  taskIcon,
  taskDomainLabel,
  taskKindLabel,
  taskPhase,
  taskStatusLabel,
  visibleTask,
  type GraphIndex,
  type Task,
  type TaskNesting,
} from "@t3tools/client-runtime/state/task-graph";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  taskDomain,
  type FactoryGetTaskResult,
  type FactoryGraphAction,
  type FactoryGraphResponse,
  type TaskDomain,
} from "@t3tools/contracts/factory";
import { taskAutonomy } from "@t3tools/client-runtime/state/factory-overview";
import { EnvironmentId, ThreadId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react-native";
import { rankTaskPickerItems } from "@t3tools/shared/factorySearch";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { uuidv4 } from "../../lib/uuid";
import { TaskMarkdown } from "./TaskMarkdown";
import { useProjects } from "../../state/entities";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import {
  deadlineKind,
  flowNesting,
  getCachedListIndex,
  lineupCandidate,
  lineupState,
  sliceOf,
  searchMatchesFor,
  taskBlockers,
  type FlowFilter,
} from "./taskGraphFlow";
import { currentChat, needsRunDetail, nodeRun, runLabel } from "./factoryRun";
import { FactoryDigestView } from "./FactoryDigestView";
import { FactoryTaskDetails, TurnProgress } from "./FactoryTurns";
import { FactoryDecisionCard } from "./FactoryDecisionCard";
import { FactoryOverview, getCachedOverview } from "./FactoryOverview";
import type { ReportWindow } from "./FactoryReport";
import {
  FactoryLayer,
  FactoryPageTabs,
  type FactoryPage,
  type FactoryTab,
} from "./FactoryPageTabs";
import { useProgressDetail } from "./TaskGraphOwnership";
import { Chip, DeadlinePill, FilterPill, TaskGraphTimeline } from "./TaskGraphTimeline";
import {
  chatResumeInput,
  openWorkChat,
  warmTaskPress,
  type Creation,
  type GraphActions,
} from "./taskGraphActions";
import { graphReadOnly } from "./taskOwnership";
import { useFactoryManager } from "./useFactoryManager";
import { useFactoryLineup } from "./useFactoryRoster";
import { FactorySearchExcerptLine, SearchHighlight } from "./factory-search-match";
import { factorySearchExcerpt } from "./factoryHistory";
import { useTaskPages } from "./useTaskPages";
import { useEnvironmentQuery, type EnvironmentQueryView } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { warmFactory } from "../../state/threadPrefetch";
import {
  getComposerDraftSnapshot,
  isComposerDraftEmpty,
  setComposerDraftText,
} from "../../state/use-composer-drafts";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

type GraphTarget = {
  readonly explicit?: boolean;
  readonly environmentId: EnvironmentId;
  readonly nodeId?: string;
};
type Actions = GraphActions;

/** The full report. Its open messes are answered in place, and its questions go to the Factory Manager. */
function ReportPane({
  actions,
  index,
  windowHours,
  onWindowHours,
}: {
  actions: Actions;
  index: GraphIndex;
  windowHours: ReportWindow;
  onWindowHours: (hours: ReportWindow) => void;
}) {
  const { environmentId, open: openThread } = actions;
  const manager = useFactoryManager(environmentId);
  const canOperate = useEnvironmentScope(
    manager.environmentId ?? environmentId,
    AuthOrchestrationOperateScope,
  );
  const { slot } = manager;
  const pasteAndOpen = (ref: ScopedThreadRef, draft: string) => {
    const key = scopedThreadKey(ref);
    const existing = getComposerDraftSnapshot(key).text;
    setComposerDraftText(key, existing.trim() ? `${existing.trimEnd()}\n\n${draft}` : draft);
    openThread(ref);
  };
  return (
    <FactoryDigestView
      environmentId={environmentId}
      // A slot still loading may hold a chat, so asking waits instead of replacing it.
      askBusy={slot.state === "loading" || manager.busy}
      askDisabled={slot.state === "empty" && (!canOperate || manager.environmentId === null)}
      onAskManager={(draft) => {
        if (slot.state === "occupied")
          pasteAndOpen(scopeThreadRef(slot.thread.environmentId, slot.thread.id), draft);
        else if (slot.state === "empty")
          void manager.createAndSlotFactoryManager((created) =>
            pasteAndOpen(
              scopeThreadRef(
                EnvironmentId.make(created.environmentId),
                ThreadId.make(created.threadId),
              ),
              draft,
            ),
          );
      }}
      onOpenThread={openThread}
      windowHours={windowHours}
      onWindowHours={onWindowHours}
      renderOpenMess={(mess) => {
        const node = mess.taskId ? index.tasks.get(mess.taskId) : undefined;
        const run = node && nodeRun(node);
        if (!node || run?.state !== "waiting_human") return null;
        const owner = teammate(node, index);
        const chat = owner ? null : currentChat(run, environmentId);
        return (
          <FactoryDecisionCard
            task={run}
            environmentId={environmentId}
            readOnly={actions.readOnly || !!owner}
            busy={actions.disabled}
            submit={async (input) => !!(await actions.submit(input))}
            title={landmark(node)}
            onOpenTask={() => actions.pick(node.id)}
            onOpenChat={chat ? () => openThread(chat) : undefined}
          />
        );
      }}
    />
  );
}

interface MergedGraph {
  readonly pages: readonly Task[];
  readonly detail: FactoryGetTaskResult | null;
  readonly graph: FactoryGraphResponse;
}
const mergedGraphs = new WeakMap<FactoryGraphResponse, MergedGraph>();
const noPages: readonly Task[] = [];

/** `mergeTaskPages`, redone only when one of its parts changes, so its cached index holds too. */
function mergedGraph(
  base: FactoryGraphResponse,
  pages: readonly Task[],
  detail: FactoryGetTaskResult | null,
) {
  if (!pages.length && !detail) return base;
  const cached = mergedGraphs.get(base);
  if (cached?.pages === pages && cached.detail === detail) return cached.graph;
  const graph = mergeTaskPages(base, pages, detail);
  mergedGraphs.set(base, { pages, detail, graph });
  return graph;
}

/** The filter that shows a task on the Tasks page. One that already does stays as it is. */
function filterShowing(
  task: Task,
  index: GraphIndex,
  filter: FlowFilter,
  found: ReturnType<typeof searchMatchesFor>,
): FlowFilter {
  const listed = listTask(task);
  // A task found by its chat alone matches no field. It is already listed, so the search stays.
  const next =
    found && visibleTask(listed, index, filter, new Set(Object.keys(found)))
      ? filter
      : revealFilter(listed, index, filter);
  // A deadline or slice filter would hide a task opened from elsewhere, so it lifts for one that misses it.
  const missesDeadline = !!filter.deadline && deadlineKind(task, Date.now()) !== filter.deadline;
  const slice = sliceOf(next);
  const missesSlice = !!slice && factorySlice(listed, getCachedListIndex(index)) !== slice;
  return missesDeadline || missesSlice
    ? {
        ...next,
        ...(missesDeadline ? { deadline: null } : {}),
        ...(missesSlice ? { slice: null } : {}),
      }
    : next;
}

export function TaskGraphScreen({ route }: StaticScreenProps<GraphTarget>) {
  const gt = useGT();
  const navigation = useNavigation();
  const servers = useAtomValue(focusEnvironment.servers);
  const labels = useSavedEnvironmentLabels();
  const preferred = useAtomValue(defaultGraphEnvironmentAtom);
  const { nodeId } = route.params;
  // Keep in-progress edits on the server where the user opened the graph.
  const [environmentId] = useState(() =>
    route.params.explicit ? route.params.environmentId : (preferred ?? route.params.environmentId),
  );
  const server = servers.find((s) => s.environmentId === environmentId);
  const query = useEnvironmentQuery(server ? focusEnvironment.graph({ environmentId }) : null);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const command = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null);
  const [selected, setSelected] = useState<string | null>(nodeId ?? null);
  // Opened at one task from a chat or the War Room: there is no Factory page behind it to go back to.
  const [direct, setDirect] = useState(nodeId !== undefined);
  const [creation, setCreation] = useState<Creation | null>(null);
  const [filter, setFilter] = useState<FlowFilter>(initialGraphFilter);
  const [intake, setIntake] = useState(false);
  const [view, setView] = useState<FactoryPage>("overview");
  // A tap on the overview goes deeper, so Back returns to it. A tab is a place of its own.
  const [jumped, setJumped] = useState(false);
  const [windowHours, setWindowHours] = useState<ReportWindow>(24);
  const openThread = useOpenLinkedThread();
  // Linked chats and ledger decisions are searched on the server, once typing pauses.
  const typed = filter.query?.trim() ?? "";
  const wanted = typed.length >= 2 ? typed : "";
  const [asked, ask] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounce the search request while typing.
  useEffect(() => {
    const timer = setTimeout(() => ask(wanted), 200);
    return () => clearTimeout(timer);
  }, [wanted]);
  // An emptied field drops the search at once instead of after the pause.
  const q = wanted && asked;
  const searchPage = useTaskPages({ environmentId, q, status: "all" }, server && q ? "" : null);
  // The pages read the listed graph. Only the open task's own view waits for its detail.
  const data = query.data ? mergedGraph(query.data, searchPage.items, null) : null;
  const index = data ? getCachedGraphIndex(data) : null;
  const summary = selected ? index?.tasks.get(selected) : undefined;
  const summaryRun = summary && nodeRun(summary);
  const needsDetail =
    !summary || needsTaskDetail(summary) || (!!summaryRun?.state && needsRunDetail(summaryRun));
  const detail = useEnvironmentQuery(
    server && selected && needsDetail
      ? focusEnvironment.getTask({ environmentId, input: { environmentId, nodeId: selected } })
      : null,
  );
  const open = data && selected ? mergedGraph(data, noPages, detail.data) : null;
  const openIndex = open ? getCachedGraphIndex(open) : null;
  const task = selected ? openIndex?.tasks.get(selected) : undefined;
  const displayIndex = openIndex ? getCachedListIndex(openIndex) : null;
  // The list can learn of a newer revision than the fetched detail, whose prose is then out of date.
  const outdated =
    task && detail.data && task.detailLoaded === false
      ? `${task.revision}:${task.updatedAt}`
      : null;
  const refreshDetail = useEffectEvent(() => detail.refresh());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refetch the open task once for each revision the list learns of first.
  useEffect(() => {
    if (outdated !== null) refreshDetail();
  }, [outdated]);
  const readOnly = graphReadOnly(canOperate && server?.status === "live", data);
  const back = () => {
    if (creation) setCreation(null);
    else if (selected && direct && navigation.canGoBack()) navigation.goBack();
    else if (selected) {
      setSelected(null);
      setDirect(false);
    } else if (intake) setIntake(false);
    else if (jumped) {
      setJumped(false);
      setView("overview");
    } else if (navigation.canGoBack()) navigation.goBack();
  };
  const holdsBack = !!(creation || (selected && !direct) || intake || jumped);
  // Opening the chat below this screen pops it, which is a link and not a step back.
  const leaving = useRef(false);
  usePreventRemove(holdsBack, ({ data }) => {
    if (leaving.current) navigation.dispatch(data.action);
    else back();
  });
  const openChat = (ref: ScopedThreadRef) => {
    // A new chat can finish starting after the user has moved on.
    if (!navigation.isFocused()) return;
    leaving.current = true;
    openThread(ref);
    leaving.current = false;
  };
  const lineup = useFactoryLineup(environmentId);
  const actions: Actions = {
    environmentId,
    lineup,
    readOnly,
    disabled: busy || readOnly,
    pick: (id) => {
      setSelected(id);
      setFeedback(null);
      if (!id) return setDirect(false);
      setIntake(false);
      const from = openIndex ?? index;
      const picked = from?.tasks.get(id);
      // Back from the task lands on a Tasks page that lists it.
      if (from && picked && !direct)
        setFilter(
          filterShowing(
            picked,
            from,
            filter,
            searchMatchesFor(searchPage.matches, searchPage.settledQuery, filter.query),
          ),
        );
    },
    create: (intent) => {
      setCreation(intent);
      setFeedback(null);
    },
    open: (ref, draft) => {
      const key = scopedThreadKey(ref);
      if (draft && isComposerDraftEmpty(getComposerDraftSnapshot(key)))
        setComposerDraftText(key, draft);
      openChat(ref);
    },
    submit: async (input) => {
      if (inFlight.current || readOnly || input.environmentId !== environmentId) return null;
      inFlight.current = true;
      setBusy(true);
      setFeedback(null);
      const answer = await command({ environmentId, input });
      inFlight.current = false;
      setBusy(false);
      if (answer._tag === "Success") {
        if (input.action === "triage")
          setFeedback({ message: gt`Plan Triage started`, error: false });
        return answer.value;
      }
      if (!isAtomCommandInterrupted(answer)) {
        const error = squashAtomCommandFailure(answer);
        setFeedback({
          message: isFocusRequestError(error)
            ? error.message
            : gt`Couldn’t confirm the task update. Check Factory.`,
          error: true,
        });
      }
      return null;
    },
  };
  const label = creation
    ? creation.kind === "create"
      ? gt`New task`
      : creation.kind === "attach_child"
        ? "Add prerequisite"
        : gt`Add follow-up`
    : selected
      ? gt`Task details`
      : intake
        ? gt`Intake`
        : gt`Factory`;
  const personal = view === "tasks" && filter.domainScope === "personal";
  const tab: FactoryTab = personal ? "personal" : view;
  const covered = !!(creation || selected || intake);
  const goTo = (next: FactoryTab) => {
    setJumped(false);
    if (next !== "tasks" && next !== "personal") return setView(next);
    setView("tasks");
    const domainScope = next === "personal" ? "personal" : "factory";
    if (domainScope === filter.domainScope) {
      // A slice belongs to the tap that asked for it. Coming in by the tab shows every task.
      if (view !== "tasks" && filter.slice) setFilter({ ...filter, slice: null });
      return;
    }
    setFilter({
      ...filter,
      domainScope,
      cluster: null,
      coreOnly: false,
      deadline: null,
      slice: null,
    });
  };
  const goDeeper = (next: FactoryPage) => {
    setView(next);
    setJumped(true);
  };
  const jumpTo = (slice: FactorySlice) => {
    setFilter({ ...initialGraphFilter, slice });
    goDeeper("tasks");
  };
  const overviewPage = view === "tasks" || view === "reports" ? null : view;
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={label}
        subtitle={labels.get(environmentId)}
        guardBack={holdsBack}
        onBack={back}
        actions={
          covered || readOnly
            ? []
            : [
                {
                  accessibilityLabel: gt`New task`,
                  icon: "plus",
                  onPress: () =>
                    actions.create({ kind: "create", domain: personal ? "personal" : "factory" }),
                },
              ]
        }
      />
      <ScreenContent surface="canvas">
        {!data || !index ? (
          <View className="flex-1 items-center justify-center gap-3 px-6">
            <Text className="text-center text-foreground-muted">
              {query.error ??
                (server ? gt`Loading tasks…` : gt`Connect to this server to open Factory.`)}
            </Text>
            {query.error ? <Button label={gt`Retry`} onPress={query.refresh} /> : null}
          </View>
        ) : (
          <>
            {feedback ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => setFeedback(null)}
                className="min-h-[44px] justify-center bg-secondary px-4 py-2 active:opacity-70"
              >
                <Text
                  accessibilityLiveRegion="polite"
                  className={
                    feedback.error
                      ? "text-sm text-danger-foreground"
                      : "text-sm text-adaptive-emerald-700-300"
                  }
                >
                  {feedback.message}
                </Text>
              </Pressable>
            ) : null}
            <View className="flex-1">
              {/* The pages keep their size under a task, so Back lands where the tap was. */}
              {direct ? null : (
                <FactoryLayer visible={!covered}>
                  <FactoryPageTabs
                    selected={tab}
                    onSelect={goTo}
                    counts={tabCounts(index, lineup.roster.filled)}
                    alert={
                      fleetMessReports(servers.filter((s) => s.environmentId === environmentId))[0]
                        ?.kind ?? null
                    }
                  />
                  {servers.length > 1 ? (
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      className="grow-0"
                      contentContainerClassName="items-center gap-1.5 px-3"
                    >
                      {servers.map((s) => (
                        <FilterPill
                          key={s.environmentId}
                          label={labels.get(s.environmentId) ?? s.environmentId}
                          active={s.environmentId === environmentId}
                          onPressIn={() => {
                            if (s.environmentId !== environmentId) warmFactory(s.environmentId);
                          }}
                          onPress={() => {
                            if (s.environmentId !== environmentId)
                              navigation.dispatch(
                                StackActions.push("TaskGraph", {
                                  environmentId: s.environmentId,
                                  explicit: true,
                                }),
                              );
                          }}
                        />
                      ))}
                    </ScrollView>
                  ) : null}
                  <View className="flex-1">
                    <FactoryLayer overlay visible={overviewPage !== null}>
                      <FactoryOverview
                        data={data}
                        index={index}
                        actions={actions}
                        page={overviewPage ?? "overview"}
                        windowHours={windowHours}
                        onWindowHours={setWindowHours}
                        onSlice={jumpTo}
                        onReport={() => goDeeper("reports")}
                        onIntake={() => setIntake(true)}
                        onLineup={() => goDeeper("lineup")}
                        refreshing={query.isPending}
                        onRefresh={query.refresh}
                      />
                    </FactoryLayer>
                    {view === "reports" ? (
                      <ReportPane
                        actions={actions}
                        index={index}
                        windowHours={windowHours}
                        onWindowHours={setWindowHours}
                      />
                    ) : view === "tasks" ? (
                      <TaskGraphTimeline
                        data={data}
                        index={index}
                        actions={actions}
                        filter={filter}
                        onFilter={setFilter}
                        searchState={{
                          matches: searchPage.matches,
                          loading: searchPage.loading || wanted !== q,
                          query: searchPage.settledQuery,
                          more: searchPage.more,
                        }}
                        onIntake={() => setIntake(true)}
                        onRefresh={query.refresh}
                        refreshing={query.isPending}
                      />
                    ) : null}
                  </View>
                </FactoryLayer>
              )}
              {covered ? (
                <View className="absolute inset-0 bg-screen android:bg-thread-canvas">
                  {/* A new task is written over the one it came from, which keeps its own edits. */}
                  {selected ? (
                    <FactoryLayer visible={!creation}>
                      {task && displayIndex ? (
                        <NativeInspector
                          key={task.id}
                          node={task}
                          actions={actions}
                          index={displayIndex}
                          nesting={flowNesting(displayIndex, filter)}
                          humanSeats={!!data.factoryHealth}
                          detail={needsDetail ? detail : null}
                        />
                      ) : (
                        <Body>
                          <Text className="text-sm text-foreground-muted">
                            {detail.error ?? gt`Loading tasks…`}
                          </Text>
                          {detail.error ? (
                            <Button label={gt`Retry`} onPress={detail.refresh} />
                          ) : null}
                        </Body>
                      )}
                    </FactoryLayer>
                  ) : intake && !creation ? (
                    <Body>
                      <Text className="text-sm text-foreground-muted">
                        {data.intakeCount
                          ? gt`Plan Triage sorts incoming tasks and handoffs in Factory.`
                          : gt`Nothing waiting for triage.`}
                      </Text>
                      {data.intakeCount > 0 ? (
                        <Button
                          label={gt`Run Plan Triage`}
                          tone="primary"
                          fullWidth
                          disabled={actions.disabled}
                          onPress={() =>
                            void actions.submit({
                              action: "triage",
                              environmentId,
                              requestId: uuidv4(),
                            })
                          }
                        />
                      ) : null}
                      <ShownRows
                        items={data.nodes.filter((n) => n.triageState === "intake")}
                        render={(n) => (
                          <TaskLink
                            key={n.id}
                            node={n}
                            environmentId={environmentId}
                            onPress={() => actions.pick(n.id)}
                          />
                        )}
                      />
                    </Body>
                  ) : null}
                  {creation ? (
                    <View className="absolute inset-0 bg-screen android:bg-thread-canvas">
                      <TaskEditor
                        creation={creation}
                        actions={actions}
                        index={index}
                        onCreated={(id, domainScope) => {
                          actions.pick(id);
                          // Stay in the world of the new task.
                          setFilter({ ...initialGraphFilter, domainScope });
                          setCreation(null);
                        }}
                      />
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
          </>
        )}
      </ScreenContent>
    </View>
  );
}

/** What each tab lists right now: live agents and releases, filled slots, and open tasks. */
function tabCounts(index: GraphIndex, lineup: number) {
  const { running, shipping } = getCachedOverview(index);
  const open = domainCounts(getCachedListIndex(index), initialGraphFilter);
  return {
    live: running.length + shipping.length,
    lineup,
    tasks: open.factory,
    personal: open.personal,
  };
}

/** A page that scrolls, with its few main actions pinned under it. */
function Body({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View className="flex-1">
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: footer ? 8 : insets.bottom + 24 }}
      >
        <View className="gap-4 p-4">{children}</View>
      </ScrollView>
      {footer ? (
        <ScrollView
          className="max-h-[50%] grow-0 border-t border-border bg-screen"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: insets.bottom + 8 }}
        >
          <View className="gap-2 px-3 pt-2">{footer}</View>
        </ScrollView>
      ) : null}
    </View>
  );
}

const taskSymbols: Record<ReturnType<typeof taskIcon>, AppSymbolName> = {
  target: "target",
  zap: "bolt.circle",
  circle: "circle",
  flame: "flame",
  "shield-check": "checkmark.shield",
  "check-circle": "checkmark.circle",
  "circle-dot": "circle.dashed.inset.filled",
};

function OwnerPill({ owner }: { owner: string }) {
  return (
    <Text
      numberOfLines={1}
      className="max-w-[40%] rounded-full bg-adaptive-amber-700-300/15 px-2 py-0.5 text-xs font-t3-medium text-adaptive-amber-700-300"
    >
      {owner}
    </Text>
  );
}

/** How much linked Factory work a personal goal or task still waits on. */
function FactoryProgress({
  progress,
}: {
  progress: { readonly done: number; readonly total: number };
}) {
  const m = useMessages();
  return (
    <Text
      numberOfLines={1}
      className={cn(
        "ml-auto shrink-0 overflow-hidden rounded-full bg-secondary px-2 py-0.5 text-xs font-t3-medium text-foreground-muted",
        progress.done === progress.total &&
          "bg-adaptive-emerald-700-300/15 text-adaptive-emerald-700-300",
      )}
    >
      {linkedFactoryLabel(progress, m)}
    </Text>
  );
}

/** The two ways to begin a subtask whose parent already has a chat. */
function ParentChatChoices({
  subtask,
  parent,
  actions,
  onDone,
}: {
  subtask: Task;
  parent: Task;
  actions: Actions;
  onDone?: () => void;
}) {
  const gt = useGT();
  const { environmentId } = actions;
  const subject = graphSubject(environmentId, subtask);
  const run = async (input: FactoryGraphAction) => {
    const result = await actions.submit(input);
    if (!result) return;
    onDone?.();
    if (result.threadId)
      actions.open(
        { environmentId: result.environmentId, threadId: result.threadId },
        result.draft,
      );
  };
  const blocked = subtask.blockedBy.length > 0;
  return (
    <View className="gap-2">
      <Button
        label={gt`Send to parent chat`}
        icon="arrow.uturn.forward"
        tone="primary"
        fullWidth
        disabled={actions.disabled}
        onPress={() => void run({ ...subject, action: "send_to_parent" })}
      />
      <Text className="text-center text-xs text-foreground-muted">
        {gt`${{ parent: landmark(parent) }} takes it on. No new thread.`}
      </Text>
      <Button
        label={gt`Start as linked agent`}
        icon="play.fill"
        fullWidth
        disabled={actions.disabled || blocked}
        onPress={() =>
          void run({
            ...subject,
            action: "start",
            ...(parent.threadId ? { parentThreadId: parent.threadId } : {}),
          })
        }
      />
      <Text className="text-center text-xs text-foreground-muted">
        {blocked
          ? gt`Finish the prerequisites first.`
          : gt`A new agent that reports back to the parent chat.`}
      </Text>
    </View>
  );
}

function ChoiceRow<T extends string>({
  disabled = false,
  inline = false,
  label,
  choices,
  value,
  onSelect,
}: {
  label: string;
  disabled?: boolean;
  /** Puts the label beside the choices to save a line. */
  inline?: boolean;
  choices: readonly { id: T; label: string }[];
  value: T | null;
  onSelect: (id: T) => void;
}) {
  return (
    <View className={inline ? "flex-row items-center gap-2" : "gap-1.5"}>
      <Text className="text-xs font-t3-medium text-foreground-muted">{label}</Text>
      <ScrollView
        horizontal
        className={inline ? "flex-1" : undefined}
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <View className="flex-row gap-2">
          {choices.map((c) => (
            <Chip
              key={c.id}
              role="radio"
              label={c.label}
              checked={value === c.id}
              disabled={disabled}
              onPress={() => onSelect(c.id)}
            />
          ))}
        </View>
      </ScrollView>
    </View>
  );
}
function Field({
  label,
  value,
  onChange,
  multiline,
  readOnly,
}: {
  label: string;
  value: string;
  onChange: (s: string) => void;
  multiline?: boolean;
  readOnly?: boolean;
}) {
  return (
    <View className="gap-1.5">
      <Text className="text-xs font-t3-medium text-foreground-muted">{label}</Text>
      <AppTextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        editable={!readOnly}
        multiline={!!multiline}
        className={cn(
          "min-h-[44px] rounded-xl border border-border bg-secondary/50 px-3 py-2 text-sm text-foreground",
          multiline && "min-h-20",
        )}
        textAlignVertical={multiline ? "top" : "center"}
      />
    </View>
  );
}
function TaskLink({
  node,
  environmentId,
  status,
  waitingBlockers,
  onPress,
  onDetails,
}: {
  node: Task;
  environmentId: EnvironmentId;
  status?: string;
  waitingBlockers?: number | undefined;
  onPress: () => void;
  /** Set where the row itself opens the task's chat. */
  onDetails?: (() => void) | undefined;
}) {
  const run = nodeRun(node);
  return (
    <View className="flex-row items-center rounded-xl bg-secondary">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[node.title, run ? runLabel(run, waitingBlockers) : status]
          .filter(Boolean)
          .join(" · ")}
        accessibilityHint={onDetails ? "Opens the task’s chat" : undefined}
        {...warmTaskPress(environmentId, node.id)}
        onPress={onPress}
        className="min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2 px-3 py-3 active:opacity-70"
      >
        <SymbolView
          name={taskSymbols[taskIcon(node)]}
          size={16}
          tintColorClassName="accent-foreground-muted"
        />
        <View className="min-w-0 flex-1 gap-1">
          <Text className="text-sm text-foreground">{node.title}</Text>
          {run ? <TurnProgress task={run} waitingBlockers={waitingBlockers} /> : null}
        </View>
        {!run && status ? (
          <Text numberOfLines={1} className="max-w-[40%] text-xs text-foreground-muted">
            {status}
          </Text>
        ) : null}
        <SymbolView
          name={onDetails ? "bubble.left" : "chevron.right"}
          size={13}
          tintColorClassName="accent-foreground-muted"
        />
      </Pressable>
      {onDetails ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open task: ${landmark(node)}`}
          className="size-[44px] items-center justify-center active:opacity-60"
          onPress={onDetails}
        >
          <SymbolView name="info.circle" size={15} tintColorClassName="accent-foreground-muted" />
        </Pressable>
      ) : null}
    </View>
  );
}

const SHOWN_ROWS = 8;

/** A list inside a longer page. It mounts a first few rows, and the rest when asked. */
function ShownRows<T>({ items, render }: { items: readonly T[]; render: (item: T) => ReactNode }) {
  const [limit, setLimit] = useState(SHOWN_ROWS);
  const hidden = items.length - limit;
  return (
    <>
      {items.slice(0, limit).map(render)}
      {hidden > 0 ? (
        <Button
          size="compact"
          tone="text"
          label={`Show ${Math.min(hidden, 4 * SHOWN_ROWS)} more`}
          onPress={() => setLimit(limit + 4 * SHOWN_ROWS)}
        />
      ) : null}
    </>
  );
}

function TaskChoices({
  title,
  options,
  selected,
  onSelect,
}: {
  title: string;
  options: readonly Task[];
  selected: readonly string[];
  onSelect: (id: string) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  // Best match first: several words, a typo, an id, a brief or a landmark all find a task.
  const [now, setNow] = useState(0);
  const found = open ? rankTaskPickerItems(options, filter, now) : [];
  const listed = new Set(found.map(({ item }) => item.id));
  // A chosen task stays listed when the search no longer finds it.
  const rows = [
    ...found,
    ...options
      .filter((option) => selected.includes(option.id) && !listed.has(option.id))
      .map((item) => ({ item, ranges: [], hint: undefined })),
  ];
  return (
    <View className="gap-1">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        className="min-h-[44px] flex-row items-center justify-between gap-2 active:opacity-60"
        onPress={() => {
          setNow(Date.now());
          setOpen(!open);
        }}
      >
        <Text className="shrink text-sm font-t3-medium text-foreground">{title}</Text>
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={13}
          tintColorClassName="accent-foreground-muted"
        />
      </Pressable>
      {open ? <Field label={gt`Find a task`} value={filter} onChange={setFilter} /> : null}
      <ShownRows
        items={rows}
        render={({ item: node, ranges, hint }) => {
          const excerpt = factorySearchExcerpt(hint);
          return (
            <Pressable
              key={node.id}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: selected.includes(node.id) }}
              className="min-h-[44px] flex-row items-center gap-2 rounded-lg px-1 py-2 active:bg-secondary"
              onPress={() => onSelect(node.id)}
            >
              <SymbolView
                name={selected.includes(node.id) ? "checkmark.circle.fill" : "circle"}
                size={17}
                tintColorClassName="accent-primary"
              />
              <View className="min-w-0 shrink gap-0.5">
                <Text className="text-sm text-foreground">
                  <SearchHighlight
                    text={landmark(node)}
                    ranges={ranges}
                    className="text-sm text-foreground"
                  />
                </Text>
                {excerpt ? <FactorySearchExcerptLine excerpt={excerpt} /> : null}
              </View>
            </Pressable>
          );
        }}
      />
    </View>
  );
}
function TaskEditor({
  creation,
  index,
  actions,
  onCreated,
}: {
  creation: Creation;
  index: GraphIndex;
  actions: Actions;
  onCreated: (id: string, domain: TaskDomain) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [requestId] = useState(() => uuidv4());
  const [chosenDomain, setDomain] = useState(creation.domain);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [acceptance, setAcceptance] = useState("");
  const [starterPrompt, setStarter] = useState("");
  const [priority, setPriority] = useState<"p0" | "p1" | "p2" | "p3">("p2");
  const [mode, setMode] = useState<Task["mode"]>("probe");
  const [kind, setKind] = useState<Task["kind"]>("task");
  const [icon, setIcon] = useState("auto");
  const [depends, setDepends] = useState<string[]>([]);
  const [blocks, setBlocks] = useState<string[]>([]);
  const toggle = (arr: string[], id: string) =>
    arr.includes(id) ? arr.filter((v) => v !== id) : [...arr, id];
  const options = [...index.tasks.values()].filter((n) => taskBand(n) !== "completed");
  // An incident always belongs to the Factory.
  const domain = kind === "incident" ? "factory" : chosenDomain;
  const save = async () => {
    const base = {
      title: title.trim(),
      description: description.trim(),
      acceptance: acceptance.trim() || null,
      starterPrompt: starterPrompt.trim() || null,
      kind,
      domain,
      mode,
      priority,
      icon: icon === "auto" ? null : icon,
      requestId,
    };
    const result = await actions.submit(
      creation.kind === "create"
        ? {
            ...base,
            action: "create",
            environmentId: actions.environmentId,
            dependsOn: depends,
            blocks,
          }
        : {
            ...base,
            ...graphSubject(actions.environmentId, creation.parent),
            action: creation.kind,
            project: creation.parent.project,
          },
    );
    if (result?.nodeId) onCreated(result.nodeId, domain);
  };
  return (
    <Body>
      {creation.kind !== "create" ? (
        <Text className="text-sm text-foreground-muted">
          {creation.kind === "attach_child"
            ? gt`Must finish before ${{ title: creation.parent.title }}`
            : gt`Starts after ${{ title: creation.parent.title }}`}
        </Text>
      ) : null}
      <Field label={gt`Title`} value={title} onChange={setTitle} />
      <Field label={gt`Description`} value={description} onChange={setDescription} multiline />
      <View className="gap-1">
        <ChoiceRow
          label={gt`Domain`}
          disabled={kind === "incident"}
          choices={(["factory", "personal"] as const).map((id) => ({
            id,
            label: taskDomainLabel(id, m),
          }))}
          value={domain}
          onSelect={setDomain}
        />
        <Text className="text-xs text-foreground-muted">
          {domain === "factory"
            ? gt`Starts a Factory thread · PR, merge queue & review.`
            : gt`Starts a normal chat in Chats.`}
        </Text>
      </View>
      <ChoiceRow
        label={gt`Kind`}
        choices={(["task", "lever", "goal", "incident"] as const).map((id) => ({
          id,
          label: taskKindLabel(id, m),
        }))}
        value={kind}
        onSelect={setKind}
      />
      <ChoiceRow
        label={gt`Priority`}
        choices={(["p0", "p1", "p2", "p3"] as const).map((id) => ({ id, label: id.toUpperCase() }))}
        value={priority}
        onSelect={setPriority}
      />
      <ChoiceRow
        label={gt`Mode`}
        choices={[
          { id: "probe", label: gt`Review first` },
          { id: "ship", label: gt`Auto-ship` },
        ]}
        value={mode}
        onSelect={setMode}
      />
      <ChoiceRow
        label={gt`Icon`}
        choices={[
          { id: "auto", label: gt`Automatic` },
          { id: "target", label: gt`Target` },
          { id: "zap", label: gt`Bolt` },
          { id: "shield-check", label: gt`Shield` },
          { id: "check-circle", label: gt`Check` },
        ]}
        value={icon}
        onSelect={setIcon}
      />
      <Field
        label={gt`Acceptance criteria`}
        value={acceptance}
        onChange={setAcceptance}
        multiline
      />
      <Field label={gt`Starter prompt`} value={starterPrompt} onChange={setStarter} multiline />
      {creation.kind === "create" ? (
        <>
          <TaskChoices
            title={gt`Depends on`}
            options={options.filter((n) => !blocks.includes(n.id))}
            selected={depends}
            onSelect={(id) => setDepends(toggle(depends, id))}
          />
          <TaskChoices
            title="Unlocks"
            options={options.filter((n) => !depends.includes(n.id))}
            selected={blocks}
            onSelect={(id) => setBlocks(toggle(blocks, id))}
          />
        </>
      ) : null}
      <Button
        tone="primary"
        fullWidth
        label={gt`Create task`}
        disabled={actions.disabled || !title.trim()}
        onPress={() => void save()}
      />
    </Body>
  );
}
type MarkdownLinks = Omit<ComponentProps<typeof TaskMarkdown>, "text">;
const LONG_TEXT = 1_200;

/** A titled piece of Markdown. A long one shows its opening until a person asks for the rest. */
function Detail({ title, body, links }: { title: string; body: string; links: MarkdownLinks }) {
  const [all, setAll] = useState(false);
  const long = body.length > LONG_TEXT * 1.5;
  // Cut between paragraphs where one ends near the limit, so no list or code block is split.
  const cut = long ? body.lastIndexOf("\n\n", LONG_TEXT) : 0;
  const folds = long && cut > LONG_TEXT / 3;
  return (
    <View className="gap-1">
      <Text className="text-xs font-t3-medium text-foreground-muted">{title}</Text>
      <TaskMarkdown text={folds && !all ? body.slice(0, cut) : body} {...links} />
      {folds ? (
        <Button
          size="compact"
          tone="text"
          label={all ? "Show less" : "Show all"}
          onPress={() => setAll(!all)}
        />
      ) : null}
    </View>
  );
}
function ReportViewer({
  node,
  environmentId,
  links,
}: {
  node: Task;
  environmentId: EnvironmentId;
  links: MarkdownLinks;
}) {
  const gt = useGT();
  // The Factory keeps no separate report for its own tasks, so asking for one always fails.
  const stored = !node.factoryTask && !node.state;
  const query = useEnvironmentQuery(
    stored
      ? focusEnvironment.graphReport({ environmentId, input: { environmentId, nodeId: node.id } })
      : null,
  );
  const report = query.data;
  const [full, setFull] = useState(false);
  const markdown =
    (report && (!full && report.tier !== "1m" ? report.summary : report.body)) ||
    node.reportSummary;
  if (!markdown && !stored) return null;
  return (
    <View className="gap-2 rounded-2xl border border-border bg-secondary/40 p-3">
      <Text className="text-sm font-t3-medium text-foreground">
        {report?.source === "ledger" ? gt`Thread summary` : gt`Submitted report`}
      </Text>
      {report && report.tier !== "1m" ? (
        <SegmentedControl
          size="compact"
          role="tab"
          options={[
            { value: "summary", label: "1m" },
            { value: "full", label: report.tier },
          ]}
          selected={full ? "full" : "summary"}
          onSelect={(v) => setFull(v === "full")}
        />
      ) : null}
      {markdown ? (
        <TaskMarkdown text={markdown} {...links} />
      ) : query.error ? null : (
        <Text className="text-sm text-foreground-muted">Loading the report…</Text>
      )}
      {report?.verifiedStatus ? (
        <Detail title={gt`Verified`} body={report.verifiedStatus} links={links} />
      ) : null}
      {report?.safeToClose != null ? (
        <Text
          className={
            report.safeToClose
              ? "text-sm text-adaptive-emerald-700-300"
              : "text-sm text-warning-foreground"
          }
        >
          {report.safeToClose ? gt`Safe to close` : gt`Follow-up needed`}
        </Text>
      ) : null}
      {query.error ? (
        <Button label={gt`Retry report`} onPress={query.refresh} tone="text" size="compact" />
      ) : null}
    </View>
  );
}
function ReportEditor({
  node,
  actions,
  onDone,
}: {
  node: Task;
  actions: Actions;
  onDone: () => void;
}) {
  const gt = useGT();
  const [tier, setTier] = useState<"1m" | "5m" | "15m">("1m");
  const [summary, setSummary] = useState("");
  const [body, setBody] = useState("");
  const [verified, setVerified] = useState("");
  const [close, setClose] = useState("no");
  const submit = async () => {
    const result = await actions.submit({
      ...graphSubject(actions.environmentId, node),
      action: "submit_report",
      tier,
      summary,
      body,
      verifiedStatus: verified,
      safeToClose: close === "yes",
    });
    if (result) onDone();
  };
  return (
    <View className="gap-2">
      <ChoiceRow
        label={gt`Report length`}
        choices={(["1m", "5m", "15m"] as const).map((id) => ({ id, label: id }))}
        value={tier}
        onSelect={setTier}
      />
      <Field label={gt`Summary`} value={summary} onChange={setSummary} />
      <Field label={gt`Report body`} value={body} onChange={setBody} multiline />
      <Field label={gt`Verification status`} value={verified} onChange={setVerified} />
      <ChoiceRow
        label={gt`Safe to close`}
        choices={[
          { id: "no", label: gt`Follow-up needed` },
          { id: "yes", label: gt`Safe to close` },
        ]}
        value={close}
        onSelect={setClose}
      />
      <View className="flex-row flex-wrap gap-2">
        <Button label={gt`Cancel`} onPress={onDone} />
        <Button
          label={gt`Submit report`}
          tone="primary"
          onPress={() => void submit()}
          disabled={!summary.trim() || !body.trim() || !verified.trim() || actions.disabled}
        />
      </View>
    </View>
  );
}

/** An equal-width 44dp action for the inspector's bottom bar. */
function BarButton({
  label,
  tone = "secondary",
  disabled = false,
  expanded,
  onPress,
}: {
  label: string;
  tone?: "primary" | "secondary";
  disabled?: boolean;
  /** Set for a button that shows or hides more of them. */
  expanded?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      accessibilityState={{ disabled, ...(expanded === undefined ? {} : { expanded }) }}
      className={cn(
        "min-h-[44px] min-w-0 flex-1 items-center justify-center rounded-full px-2 active:opacity-70",
        disabled
          ? "bg-subtle-strong opacity-50"
          : tone === "primary"
            ? "bg-primary"
            : "bg-secondary",
      )}
      onPress={onPress}
    >
      <Text
        numberOfLines={2}
        adjustsFontSizeToFit
        minimumFontScale={0.85}
        className={cn(
          "text-center text-sm font-t3-medium",
          disabled
            ? "text-foreground-muted"
            : tone === "primary"
              ? "text-primary-foreground"
              : "text-secondary-foreground",
        )}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const relations = ["depends", "blocks", "parent", "retires"] as const;

/** The pickers that link a task to others. Every open task is a candidate, so they list on demand. */
function LinkEditor({ node, index, actions }: { node: Task; index: GraphIndex; actions: Actions }) {
  const gt = useGT();
  const incoming = index.incoming.get(node.id) ?? [];
  const outgoing = index.outgoing.get(node.id) ?? [];
  const candidates = [...index.tasks.values()].filter(
    (n) => n.id !== node.id && !teammate(n, index) && taskBand(n) !== "completed",
  );
  const titles = {
    depends: gt`Depends on`,
    blocks: "Unlocks",
    parent: gt`Parent`,
    retires: gt`Retires`,
  };
  return (
    <View className="gap-2">
      {relations.map((relation) => {
        if (relation === "parent" && node.parentId) return null;
        const upstream = relation === "depends";
        const kind = upstream ? "blocks" : relation;
        const linked = new Set(
          upstream
            ? incoming.filter((l) => l.kind === kind).map((l) => l.from)
            : outgoing.filter((l) => l.kind === kind).map((l) => l.to),
        );
        return (
          <TaskChoices
            key={relation}
            title={titles[relation]}
            selected={[]}
            options={candidates.filter((n) => !linked.has(n.id))}
            onSelect={(id) => {
              const other = index.tasks.get(id);
              if (!other) return;
              void actions.submit({
                ...graphSubject(actions.environmentId, upstream ? other : node),
                action: "link",
                edgeKind: kind,
                targetNodeId: upstream ? node.id : id,
              });
            }}
          />
        );
      })}
    </View>
  );
}

function NativeInspector({
  node,
  index,
  nesting,
  actions,
  humanSeats,
  detail,
}: {
  node: Task;
  index: GraphIndex;
  nesting: TaskNesting;
  actions: Actions;
  /** The Factory launches autonomous work itself, so the lineup seats a person's focus only. */
  humanSeats: boolean;
  /** The rest of a task that opened from its summary. Null when the summary was whole. */
  detail: Pick<EnvironmentQueryView<unknown>, "data" | "error" | "isPending" | "refresh"> | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const progressDetail = useProgressDetail();
  const { environmentId, disabled } = actions;
  const owner = teammate(node, index);
  const readOnly = actions.readOnly || !!owner;
  const [requestId] = useState(() => uuidv4());
  const subject = graphSubject(environmentId, node);
  const [draft, setDraft] = useState<{ prompt: string; revision: Task["revision"] } | null>(null);
  const [chosen, setChosen] = useState<ProjectId | null>(null);
  const [reporting, setReporting] = useState(false);
  const [editLinks, setEditLinks] = useState(false);
  const [showContext, setShowContext] = useState(false);
  const [moreActions, setMoreActions] = useState(false);
  // A summary leaves the prompt out, so editing it would save over text nobody has seen.
  const partial = node.detailLoaded === false;
  const prompt = draft?.prompt ?? node.starterPrompt ?? "";
  const changed = prompt !== (node.starterPrompt ?? "");
  const obsolete = changed && draft?.revision !== node.revision;
  const projects = useProjects().filter((p) => p.environmentId === environmentId && !p.archivedAt);
  const projectId = matchTaskProject(node.project, projects, chosen);
  const leverage = leverageLabel(node, index, m);
  const factory = linkedFactoryProgress(node, index);
  const dependencies = taskBlockers(node, index, nesting);
  const blockers = dependencies.length;
  const phase = taskPhase(node, blockers > 0);
  const done = phase === "completed";
  const subtasks = nesting.subtasks.get(node.id) ?? [];
  // An unstarted subtask of a task with a chat can go to that chat instead of a new agent.
  const parent = readOnly ? null : parentChat(node, index);
  const parked = node.triageState === "parked";
  const act = (
    action: "accept_prereqs" | "park" | "unpark" | "promote" | "cram" | "uncram" | "done",
  ) => void actions.submit({ ...subject, action });
  const crammed = Boolean(node.crammedAt);
  // Shown to every viewer, since a read-only one has no buttons to read the state from.
  const domain = taskDomain(node);
  // The lineup covers live Factory work. A personal task keeps its own cram.
  const { lineup } = actions;
  const rosterKey = taskRosterKey(node.id);
  // Every open Factory task of the user's own can take a slot, queued or not.
  const slot = lineupCandidate(node, index.primaryOwner, humanSeats)
    ? lineupState(node, lineup.roster)
    : null;
  const inLineup = domain === "factory" && lineup.roster.keys.has(rosterKey);
  const queued =
    Boolean(node.queueTopAt) ||
    (domain === "factory" && lineup.settings.queuePinned?.includes(rosterKey) === true);
  const slotStatus = done
    ? null
    : inLineup
      ? gt`In lineup`
      : domain !== "factory" && crammed
        ? gt`Crammed in Now`
        : queued
          ? gt`Queued next`
          : null;
  // An incident always belongs to the Factory, and a finished task keeps the world it ran in.
  const canMoveDomain = !readOnly && !done && node.kind !== "incident";
  const start = async () => {
    const result = await actions.submit({
      ...subject,
      ...(owner
        ? { action: "discuss" as const, requestId }
        : {
            action: "start" as const,
            ...(partial ? {} : { starterPrompt: prompt.trim() || null }),
          }),
      ...(projectId ? { projectId } : {}),
    });
    if (result?.threadId)
      actions.open(
        { environmentId: result.environmentId, threadId: result.threadId },
        result.draft,
      );
  };
  const links = [...(index.incoming.get(node.id) ?? []), ...(index.outgoing.get(node.id) ?? [])];
  // The agent graph already draws the unfinished tasks around a Factory task.
  const listedLinks = links.filter((edge) => {
    const other = index.tasks.get(edge.to === node.id ? edge.from : edge.to);
    return (
      other && (!run || editLinks || edge.kind !== "blocks" || taskBand(other) === "completed")
    );
  });
  const workspace =
    projects.length > 1 ? (
      <ChoiceRow
        label={gt`Agent workspace`}
        choices={projects.map((p) => ({ id: p.id, label: p.title }))}
        value={projectId}
        onSelect={setChosen}
      />
    ) : null;
  const run = nodeRun(node);
  const ready = run?.state === "ready" || run?.state === "unstarted";
  const chat = currentChat(run ?? node, environmentId);
  const canStart = !owner && !readOnly && !done && !parked && (ready || (!run?.state && !chat));
  // The Factory launches an autonomous task from its saved prompt, so an unsaved edit would be lost.
  const saveFirst = !!run?.state && taskAutonomy(node) === "auto" && changed;
  const markdown: MarkdownLinks = {
    environmentId,
    onOpenTask: actions.pick,
    onOpenThread: actions.open,
  };
  const openChat =
    !owner && chat ? (
      <Button
        label={gt`Open agent chat`}
        icon="bubble.left"
        fullWidth
        tone={canStart ? "secondary" : "primary"}
        // Opening a settled chat resumes it, which a busy or read-only Factory cannot do.
        disabled={actions.disabled && !!chatResumeInput(node, chat, actions)}
        onPress={() => void openWorkChat(node, chat, actions)}
      />
    ) : null;
  const go =
    owner && !actions.readOnly ? (
      <View className="flex-row gap-2">
        {!done ? (
          <BarButton
            label={gt`Bump priority`}
            disabled={disabled}
            onPress={() => void actions.submit({ ...subject, action: "bump" })}
          />
        ) : null}
        <BarButton
          tone="primary"
          label={gt`Chat about this`}
          disabled={disabled}
          onPress={() => void start()}
        />
      </View>
    ) : canStart ? (
      <>
        {/* A task queued for another turn keeps the chat of its last one within reach. */}
        {openChat}
        <Text className="text-center text-xs text-foreground-muted">
          {blockers
            ? gt`Finish the prerequisites first.`
            : saveFirst
              ? "Save the edited prompt before starting."
              : run?.state
                ? "Start queues the next turn."
                : prompt.trim() || (partial && node.hasStarterPrompt)
                  ? gt`Sends the prompt and context.`
                  : gt`Opens a draft for you to send.`}
        </Text>
        <Button
          label={phase === "starting" ? gt`Resume start` : gt`Start agent`}
          tone="primary"
          fullWidth
          onPress={() => void start()}
          disabled={disabled || obsolete || saveFirst || blockers > 0}
        />
      </>
    ) : (
      openChat
    );
  const { origin } = node;
  const fromIncident = origin?.kind === "incident" || node.kind === "incident" || node.isEmergency;
  const originThread =
    origin?.threadId && origin.threadId !== (node.execution?.threadId ?? node.threadId)
      ? {
          environmentId: origin.environmentId
            ? EnvironmentId.make(origin.environmentId)
            : environmentId,
          threadId: ThreadId.make(origin.threadId),
        }
      : null;
  const originLink = fromIncident ? (
    <Button
      label={gt`Open War Room`}
      icon="exclamationmark.shield"
      fullWidth
      onPress={() =>
        navigation.navigate("CustomerWatch", {
          incidentId: origin?.incidentKey ?? node.incidentKey ?? node.id,
        })
      }
    />
  ) : originThread ? (
    <Button
      label={gt`Open origin chat`}
      icon="bubble.left"
      fullWidth
      onPress={() => actions.open(originThread)}
    />
  ) : origin?.kind === "system" || origin?.kind === "legacy" ? (
    <Text className="text-xs text-foreground-muted">
      {origin.kind === "system" ? gt`Automated task` : gt`Origin not recorded`}
    </Text>
  ) : null;
  const lifecycle =
    !done && !readOnly ? (
      <>
        {/* A row of their own, so four labels never share one phone-width row. */}
        {parked || node.kind === "errand" || node.kind === "incident" ? null : (
          <View className="flex-row gap-2">
            {domain !== "factory" ? (
              <BarButton
                disabled={disabled || queued}
                label={queued ? gt`Queued next` : gt`Queue next`}
                onPress={() => act("promote")}
              />
            ) : inLineup && !queued ? null : (
              <BarButton
                disabled={disabled}
                label={queued ? gt`Unpin from queue` : gt`Queue next`}
                onPress={() => {
                  // The board caps ready tasks. One outside that window is surfaced first.
                  if (!queued) return slot ? lineup.pinToQueue(rosterKey) : act("promote");
                  void lineup.unpinFromQueue(
                    rosterKey,
                    node.queueTopAt
                      ? {
                          environmentId,
                          ...(typeof node.revision === "number"
                            ? { expectedRevision: node.revision }
                            : {}),
                        }
                      : undefined,
                  );
                }}
              />
            )}
            {domain !== "factory" ? (
              <BarButton
                disabled={disabled}
                label={crammed ? gt`Uncram` : gt`Cram into Now`}
                onPress={() => act(crammed ? "uncram" : "cram")}
              />
            ) : inLineup ? (
              <BarButton label={gt`Remove from lineup`} onPress={() => lineup.remove(rosterKey)} />
            ) : slot ? (
              <BarButton
                disabled={slot === "full"}
                label={
                  slot === "add"
                    ? gt`Add to lineup`
                    : gt`Lineup full (${{ filled: lineup.roster.filled }}/${{ size: lineup.roster.size }})`
                }
                onPress={() => lineup.add(rosterKey)}
              />
            ) : null}
          </View>
        )}
        <View className="flex-row gap-2">
          {node.kind !== "incident" ? (
            <BarButton
              label={parked ? gt`Unpark` : gt`Park`}
              disabled={disabled}
              onPress={() => act(parked ? "unpark" : "park")}
            />
          ) : null}
          {parked || node.effectivePriority.toLowerCase() === "p0" ? null : (
            <BarButton
              label={gt`Bump priority`}
              disabled={disabled}
              onPress={() => void actions.submit({ ...subject, action: "bump" })}
            />
          )}
        </View>
      </>
    ) : null;
  const manage = !done && !readOnly;
  return (
    <Body
      footer={
        go || manage ? (
          <>
            {manage && moreActions ? lifecycle : null}
            {go}
            {manage ? (
              <View className="flex-row gap-2">
                <BarButton
                  label={gt`Mark done`}
                  tone={go ? "secondary" : "primary"}
                  disabled={disabled}
                  onPress={() => act("done")}
                />
                <BarButton
                  label={moreActions ? "Fewer actions" : "More actions"}
                  expanded={moreActions}
                  onPress={() => setMoreActions(!moreActions)}
                />
              </View>
            ) : null}
          </>
        ) : undefined
      }
    >
      {detail && !detail.data && (partial || detail.error) ? (
        <View className="min-h-[44px] flex-row items-center gap-2 rounded-xl bg-secondary py-1 pr-1.5 pl-3">
          <Text
            accessibilityLiveRegion="polite"
            className="min-w-0 flex-1 text-[13px] leading-[18px] text-foreground-muted"
          >
            {detail.error
              ? `Showing the summary. ${detail.error}`
              : "Loading the full task. This is its summary."}
          </Text>
          {detail.error ? (
            <Button
              size="compact"
              label={gt`Retry`}
              loading={detail.isPending}
              onPress={detail.refresh}
            />
          ) : null}
        </View>
      ) : null}
      <View className="gap-1.5">
        <View className="flex-row items-center gap-2">
          <SymbolView
            name={taskSymbols[taskIcon(node, !links.length)]}
            size={16}
            tintColorClassName="accent-foreground-muted"
          />
          <Text className="flex-1 text-xs font-t3-medium text-foreground-muted">
            {[
              taskKindLabel(node.kind, m),
              node.priority.toUpperCase(),
              // Who runs a task is a Factory question. Personal work keeps its mode.
              domain === "factory" ? null : node.mode === "ship" ? gt`Auto-ship` : gt`Review first`,
            ]
              .filter(Boolean)
              .join("  ·  ")}
          </Text>
          {owner ? <OwnerPill owner={owner} /> : null}
        </View>
        <Text className="font-t3-bold text-xl text-foreground">{landmark(node)}</Text>
        {landmark(node) !== node.title ? (
          <Text className="text-sm text-foreground-muted">{node.title}</Text>
        ) : null}
        {node.threadTitle &&
        node.threadTitle !== node.title &&
        node.threadTitle !== landmark(node) ? (
          <Text className="text-sm text-foreground-muted">{node.threadTitle}</Text>
        ) : null}
        <Text className="text-sm text-foreground-muted">
          {[
            run?.state
              ? null
              : phase === "blocked" && isDependencyWaitingTask(node, blockers)
                ? dependencyWaitLabel(blockers)
                : taskStatusLabel(node, { phase, blockers }, m),
            // A release in flight shows its own stage below, in more detail than this would.
            progressDetail(run?.delivery?.phase ? { ...node, deliveryStage: null } : node, true),
            canMoveDomain ? null : taskDomainLabel(domain, m),
            leverage,
            node.project,
            done
              ? node.doneAt && focusTime(node.doneAt, true)
              : node.deadlineAt && `Due ${focusTime(node.deadlineAt, true)}`,
          ]
            .filter(Boolean)
            .join("  ·  ")}
        </Text>
        {slotStatus || (!done && node.deadlineAt) ? (
          <View className="flex-row flex-wrap items-center gap-1.5">
            {slotStatus ? (
              <Text className="overflow-hidden rounded-full bg-secondary px-2 py-0.5 text-xs font-t3-medium text-foreground">
                {slotStatus}
              </Text>
            ) : null}
            <DeadlinePill task={node} />
          </View>
        ) : null}
        {originLink}
      </View>
      {run ? (
        <FactoryTaskDetails
          task={run}
          environmentId={environmentId}
          busy={disabled}
          readOnly={readOnly}
          waitingBlockers={isDependencyWaitingTask(node, blockers) ? blockers : undefined}
          node={node}
          teammate={owner}
          findTitle={(id) => {
            const other = index.tasks.get(id);
            return other && landmark(other);
          }}
          links={taskNeighbors(node, (id) => index.tasks.get(id), dependencies)}
          submit={async (input) => !!(await actions.submit(input))}
          onOpen={actions.open}
          onPickTask={actions.pick}
        />
      ) : null}
      {owner && !actions.readOnly ? (
        workspace
      ) : !done && !readOnly ? (
        <>
          <ChoiceRow
            label={gt`Priority`}
            disabled={disabled}
            choices={taskPriorities.map((id) => ({ id, label: id.toUpperCase() }))}
            value={taskPriorities.find((p) => p === node.priority) ?? null}
            onSelect={(priority) => {
              if (priority !== node.priority)
                void actions.submit({ ...subject, action: "priority", priority });
            }}
          />
          {canMoveDomain ? (
            <View className="gap-1">
              <ChoiceRow
                inline
                label={gt`Domain`}
                disabled={disabled}
                choices={(["factory", "personal"] as const).map((id) => ({
                  id,
                  label: taskDomainLabel(id, m),
                }))}
                value={domain}
                onSelect={(next) => {
                  if (next !== domain)
                    void actions
                      .submit({ ...subject, action: "set_domain", domain: next })
                      .then((result) => {
                        if (result?.nodeId && result.nodeId !== node.id)
                          actions.pick(result.nodeId);
                      });
                }}
              />
              <Text className="text-xs text-foreground-muted">
                {domain === "factory"
                  ? gt`Starts a Factory thread · PR, merge queue & review.`
                  : gt`Starts a normal chat in Chats.`}
              </Text>
            </View>
          ) : null}
        </>
      ) : null}
      {parent ? (
        <View className="gap-2 rounded-xl border border-border p-3">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            {gt`${{ parent: landmark(parent) }} already has a chat`}
          </Text>
          <ParentChatChoices subtask={node} parent={parent} actions={actions} />
        </View>
      ) : null}
      {subtasks.length ? (
        <View className="gap-2">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            {gt`Subtasks ${{ done: subtasks.filter((t) => taskBand(t) === "completed").length }}/${{ total: subtasks.length }}`}
          </Text>
          <ShownRows
            items={subtasks}
            render={(subtask) => {
              const waits = taskBlockers(subtask, index, nesting).length;
              const subtaskPhase = taskPhase(subtask, waits > 0);
              const waitingBlockers = isDependencyWaitingTask(subtask, waits) ? waits : undefined;
              const subChat = teammate(subtask, index)
                ? null
                : currentChat(nodeRun(subtask) ?? subtask, environmentId);
              const inspect = () => actions.pick(subtask.id);
              return (
                <TaskLink
                  key={subtask.id}
                  node={subtask}
                  environmentId={environmentId}
                  waitingBlockers={waitingBlockers}
                  status={
                    subtaskPhase === "blocked" && waitingBlockers
                      ? dependencyWaitLabel(waitingBlockers)
                      : taskStatusLabel(
                          subtask,
                          { phase: subtaskPhase, blockers: waits, short: true },
                          m,
                        )
                  }
                  onPress={subChat ? () => void openWorkChat(subtask, subChat, actions) : inspect}
                  onDetails={subChat ? inspect : undefined}
                />
              );
            }}
          />
        </View>
      ) : null}
      {factory ? (
        <View className="gap-2">
          <View className="flex-row items-center justify-between gap-2">
            <Text className="text-xs font-t3-medium text-foreground-muted">{gt`Linked Factory work`}</Text>
            <FactoryProgress progress={factory} />
          </View>
          {/* Opening a Factory task switches the graph to the Factory tab. */}
          <ShownRows
            items={factory.nodes}
            render={(linked) => (
              <TaskLink
                key={linked.id}
                node={linked}
                environmentId={environmentId}
                status={phaseLabel(taskPhase(linked), m)}
                onPress={() => actions.pick(linked.id)}
              />
            )}
          />
        </View>
      ) : null}
      {!ready && node.description ? (
        <Detail title={gt`Description`} body={node.description} links={markdown} />
      ) : null}
      {!ready && node.acceptance ? (
        <Detail title={gt`Acceptance criteria`} body={node.acceptance} links={markdown} />
      ) : null}
      {node.reportRef || node.reportSummary || ((done || phase === "review") && node.threadId) ? (
        <ReportViewer node={node} environmentId={environmentId} links={markdown} />
      ) : null}
      {node.proposedPrereqs.length ? (
        <View className="gap-2 rounded-xl bg-warning/10 p-3">
          <Text className="font-t3-medium text-sm text-warning-foreground">{gt`Proposed prerequisites`}</Text>
          {node.proposedPrereqs.map((p) => (
            <Text key={p.id} className="text-sm text-foreground">
              {p.priority.toUpperCase()} · {p.title}
            </Text>
          ))}
          {!done && !readOnly ? (
            <Button
              size="compact"
              label={gt`Accept prereqs`}
              onPress={() => act("accept_prereqs")}
              disabled={disabled}
            />
          ) : null}
        </View>
      ) : null}
      {done || readOnly ? (
        prompt ? (
          <Detail title={gt`Starter prompt`} body={prompt} links={markdown} />
        ) : null
      ) : (
        <>
          <Field
            label={gt`Starter prompt`}
            value={prompt}
            onChange={(value) =>
              setDraft({ prompt: value, revision: draft?.revision ?? node.revision })
            }
            multiline
            readOnly={partial}
          />
          {partial ? (
            <Text className="text-xs text-foreground-muted">
              {detail?.error
                ? "The prompt can be edited once the full task loads."
                : "Loading the full prompt…"}
            </Text>
          ) : changed ? (
            obsolete ? (
              <Button label={gt`Task changed. Reload prompt`} onPress={() => setDraft(null)} />
            ) : (
              <Button
                label={gt`Save prompt`}
                size="compact"
                disabled={disabled}
                onPress={() =>
                  void actions
                    .submit({
                      ...subject,
                      action: "save_prompt",
                      starterPrompt: prompt.trim() || null,
                    })
                    .then((r) => {
                      if (r) setDraft(null);
                    })
                }
              />
            )
          ) : null}
        </>
      )}
      {node.contextPacket ? (
        <View className="gap-1">
          <Button
            size="compact"
            label={gt`Context packet`}
            onPress={() => setShowContext(!showContext)}
          />
          {showContext ? <TaskMarkdown text={node.contextPacket} {...markdown} /> : null}
        </View>
      ) : null}
      {canStart ? workspace : null}
      <ShownRows
        items={listedLinks}
        render={(edge) => {
          const upstream = edge.to === node.id;
          const other = index.tasks.get(upstream ? edge.from : edge.to);
          const source = index.tasks.get(edge.from);
          if (!other || !source) return null;
          const label =
            edge.kind === "blocks"
              ? upstream
                ? gt`Depends on`
                : gt`Unlocks`
              : edge.kind === "parent"
                ? upstream
                  ? gt`Child`
                  : gt`Parent`
                : upstream
                  ? gt`Retired by`
                  : gt`Retires`;
          return (
            <View key={other.id + edge.kind} className="gap-1">
              <Text className="text-xs font-t3-medium text-foreground-muted">{label}</Text>
              <TaskLink
                node={other}
                environmentId={environmentId}
                onPress={() => actions.pick(other.id)}
              />
              {editLinks &&
              !done &&
              !readOnly &&
              !teammate(other, index) &&
              taskBand(other) !== "completed" ? (
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Unlink`}
                  disabled={disabled}
                  onPress={() =>
                    void actions.submit({
                      ...graphSubject(environmentId, source),
                      action: "unlink",
                      targetNodeId: edge.to,
                      edgeKind: edge.kind,
                    })
                  }
                />
              ) : null}
            </View>
          );
        }}
      />
      {!readOnly && !done ? (
        <>
          <Button
            label={editLinks ? gt`Finish editing` : gt`Edit links`}
            size="compact"
            tone="text"
            onPress={() => setEditLinks(!editLinks)}
          />
          {editLinks ? <LinkEditor node={node} index={index} actions={actions} /> : null}
        </>
      ) : null}
      {!readOnly ? (
        <View className="flex-row flex-wrap gap-2 border-t border-border pt-3">
          <Button
            label={gt`Add follow-up`}
            size="compact"
            disabled={disabled}
            onPress={() => actions.create({ kind: "add_followup", parent: node, domain })}
          />
          {!done ? (
            <Button
              label="Add prerequisite"
              size="compact"
              disabled={disabled}
              onPress={() => actions.create({ kind: "attach_child", parent: node, domain })}
            />
          ) : null}
          {!reporting ? (
            <Button
              label={gt`Submit report`}
              size="compact"
              disabled={disabled}
              onPress={() => setReporting(true)}
            />
          ) : null}
        </View>
      ) : null}
      {reporting && !readOnly ? (
        <ReportEditor node={node} actions={actions} onDone={() => setReporting(false)} />
      ) : null}
    </Body>
  );
}
