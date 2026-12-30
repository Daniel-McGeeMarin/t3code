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
import {
  factoryUiVariantOption,
  factoryUiVariants,
} from "@t3tools/client-runtime/state/factory-ui-variant";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import { focusTime, taskRosterKey } from "@t3tools/client-runtime/state/focus";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  dependencyWaitLabel,
  graphIndex,
  isDependencyWaitingTask,
  mergeTaskPages,
  graphResumeInput,
  graphSubject,
  initialGraphFilter,
  landmark,
  leverageLabel,
  linkedFactoryLabel,
  linkedFactoryProgress,
  listIndex,
  listTask,
  matchTaskProject,
  openBlockers,
  parentChat,
  phaseLabel,
  inPipeline,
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
import { taskDomain, type FactoryGraphAction, type TaskDomain } from "@t3tools/contracts/factory";
import { EnvironmentId, ThreadId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react-native";
import { rankTaskPickerItems } from "@t3tools/shared/factorySearch";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { uuidv4 } from "../../lib/uuid";
import { TaskMarkdown } from "./TaskMarkdown";
import { useProjects } from "../../state/entities";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import {
  deadlineKind,
  flowNesting,
  lineupCandidate,
  lineupState,
  sliceOf,
  searchMatchesFor,
  type FlowFilter,
} from "./taskGraphFlow";
import { currentChat, needsRunDetail, nodeRun, runLabel, showTaskStatus } from "./factoryRun";
import { FactoryDigestView } from "./FactoryDigestView";
import { FactoryTaskDetails, TurnProgress } from "./FactoryTurns";
import { FactoryDecisionCard } from "./FactoryDecisionCard";
import { FactoryOverview } from "./FactoryOverview";
import type { ReportWindow } from "./FactoryReport";
import { AstraMobileFactoryHome } from "./variants/AstraMobileFactoryHome";
import {
  FactoryPageTabs,
  factoryTabs,
  type FactoryPage,
  type FactoryTab,
} from "./variants/FactoryPageTabs";
import { HybridMobileFactory } from "./variants/HybridMobileFactory";
import { useProgressDetail } from "./TaskGraphOwnership";
import { Chip, FilterPill, TaskGraphTimeline } from "./TaskGraphTimeline";
import type { Creation, GraphActions } from "./taskGraphActions";
import { useFactoryManager } from "./useFactoryManager";
import { useFactoryLineup } from "./useFactoryRoster";
import { FactorySearchExcerptLine, SearchHighlight } from "./factory-search-match";
import { factorySearchExcerpt } from "./factoryHistory";
import { useTaskPages } from "./useTaskPages";
import { factoryUiVariantAtom, saveMobilePreferences } from "../../state/preferences";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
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
        return (
          <FactoryDecisionCard
            task={run}
            environmentId={environmentId}
            readOnly={actions.readOnly || !!teammate(node, index)}
            busy={actions.disabled}
            submit={async (input) => !!(await actions.submit(input))}
            title={landmark(node)}
            onOpenTask={() => actions.pick(node.id)}
          />
        );
      }}
    />
  );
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
  const [creation, setCreation] = useState<Creation | null>(null);
  const [filter, setFilter] = useState<FlowFilter>(initialGraphFilter);
  const [intake, setIntake] = useState(false);
  const [chosenView, setView] = useState<FactoryPage>("overview");
  const variant = useAtomValue(factoryUiVariantAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  // The Opus overview holds the agents and the lineup, so a switch from either page lands there.
  const view =
    variant === "opus" && (chosenView === "live" || chosenView === "lineup")
      ? "overview"
      : chosenView;
  // A tap on the overview goes deeper, so Back returns to it. A tab is a place of its own.
  const [jumped, setJumped] = useState(false);
  const [windowHours, setWindowHours] = useState<ReportWindow>(24);
  const openThread = useOpenLinkedThread();
  const base = query.data;
  const summary =
    base && selected
      ? [...base.nodes, ...base.completedNodes].find((node) => node.id === selected)
      : null;
  const summaryRun = summary && nodeRun(summary);
  const needsDetail =
    !summary || summary.detailLoaded === false || (summaryRun?.state && needsRunDetail(summaryRun));
  const detail = useEnvironmentQuery(
    server && selected && needsDetail
      ? focusEnvironment.getTask({ environmentId, input: { environmentId, nodeId: selected } })
      : null,
  );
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
  const data = base ? mergeTaskPages(base, searchPage.items, detail.data) : null;
  const index = data ? graphIndex(data) : null;
  const displayIndex = index ? listIndex(index) : null;
  const task = selected ? index?.tasks.get(selected) : null;
  // Opening a task from Chats, or a linked Factory prerequisite, switches to the task's own tab.
  const [revealed, setRevealed] = useState<string | null>(null);
  const nowMs = useNowMinuteMs();
  if (index && task && revealed !== task.id) {
    setRevealed(task.id);
    // A task found by its chat alone matches no field. It is already listed, so the search stays.
    const found = searchMatchesFor(searchPage.matches, searchPage.settledQuery, filter.query);
    const next =
      found && visibleTask(listTask(task), index, filter, new Set(Object.keys(found)))
        ? filter
        : revealFilter(listTask(task), index, filter);
    // A deadline or slice filter would hide a task opened from elsewhere, so it lifts for one that misses it.
    const missesDeadline = !!filter.deadline && deadlineKind(task, nowMs) !== filter.deadline;
    const slice = sliceOf(next);
    const missesSlice =
      !!slice && !!displayIndex && factorySlice(listTask(task), displayIndex) !== slice;
    if (missesDeadline || missesSlice)
      setFilter({
        ...next,
        ...(missesDeadline ? { deadline: null } : {}),
        ...(missesSlice ? { slice: null } : {}),
      });
    else if (next !== filter) setFilter(next);
  }
  const readOnly =
    !canOperate || server?.status !== "live" || data?.sources.checkin.status !== "fresh";
  const back = () => {
    if (creation) setCreation(null);
    else if (selected) setSelected(null);
    else if (intake) setIntake(false);
    else if (jumped) {
      setJumped(false);
      setView("overview");
    } else if (navigation.canGoBack()) navigation.goBack();
  };
  // Opening the chat below this screen pops it, which is a link and not a step back.
  const leaving = useRef(false);
  usePreventRemove(!!(creation || selected || intake || jumped), ({ data }) => {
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
      if (id) setIntake(false);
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
    : task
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
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={label}
        subtitle={labels.get(environmentId)}
        guardBack={!!(selected || creation || intake || jumped)}
        onBack={back}
        menus={
          covered
            ? []
            : [
                {
                  title: `Factory design: ${factoryUiVariantOption(variant).name}`,
                  icon: "square.grid.2x2",
                  items: factoryUiVariants.map(({ value, name }) => ({
                    id: value,
                    title: name,
                    selected: value === variant,
                    onPress: () => void savePreferences({ factoryUiVariant: value }),
                  })),
                },
              ]
        }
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
            {creation ? (
              <TaskEditor
                creation={creation}
                actions={actions}
                index={index}
                onCreated={(id, domainScope) => {
                  // Stay in the world of the new task.
                  setFilter({ ...initialGraphFilter, domainScope });
                  setCreation(null);
                  actions.pick(id);
                }}
              />
            ) : selected && (!task || (needsDetail && !detail.data)) ? (
              <Body>
                <Text className="text-sm text-foreground-muted">
                  {detail.error ?? gt`Loading tasks…`}
                </Text>
                {detail.error ? <Button label={gt`Retry`} onPress={detail.refresh} /> : null}
              </Body>
            ) : task && displayIndex ? (
              <NativeInspector
                key={task.id}
                node={task}
                actions={actions}
                index={displayIndex}
                nesting={flowNesting(displayIndex, filter)}
              />
            ) : intake ? (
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
                      void actions.submit({ action: "triage", environmentId, requestId: uuidv4() })
                    }
                  />
                ) : null}
                {data.nodes
                  .filter((n) => n.triageState === "intake")
                  .map((n) => (
                    <TaskLink key={n.id} node={n} onPress={() => actions.pick(n.id)} />
                  ))}
              </Body>
            ) : null}
            {/* The overview stays mounted under a task, so Back lands where the tap was. */}
            <View className={covered ? "hidden" : "flex-1"}>
              {variant === "opus" ? (
                <View className="gap-1 px-3 pt-1 pb-1.5">
                  <SegmentedControl
                    role="tab"
                    options={factoryTabs.opus}
                    selected={tab}
                    onSelect={goTo}
                  />
                </View>
              ) : (
                <FactoryPageTabs
                  tabs={factoryTabs[variant]}
                  selected={tab}
                  onSelect={goTo}
                  alert={
                    fleetMessReports(servers.filter((s) => s.environmentId === environmentId))[0]
                      ?.kind ?? null
                  }
                />
              )}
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
              ) : variant === "astra" ? (
                <AstraMobileFactoryHome
                  data={data}
                  index={index}
                  actions={actions}
                  page={view}
                  show={goDeeper}
                  onSlice={jumpTo}
                  refresh={query.refresh}
                  refreshing={query.isPending}
                />
              ) : variant === "opus" ? (
                <FactoryOverview
                  data={data}
                  index={index}
                  actions={actions}
                  windowHours={windowHours}
                  onWindowHours={setWindowHours}
                  onSlice={jumpTo}
                  onReport={() => goDeeper("reports")}
                  onIntake={() => setIntake(true)}
                  refreshing={query.isPending}
                  onRefresh={query.refresh}
                />
              ) : (
                <HybridMobileFactory
                  data={data}
                  index={index}
                  actions={actions}
                  page={view}
                  windowHours={windowHours}
                  onWindowHours={setWindowHours}
                  onSlice={jumpTo}
                  onReport={() => goDeeper("reports")}
                  onIntake={() => setIntake(true)}
                  onLineup={() => goDeeper("lineup")}
                  refreshing={query.isPending}
                  onRefresh={query.refresh}
                />
              )}
            </View>
          </>
        )}
      </ScreenContent>
    </View>
  );
}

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
  status,
  waitingBlockers,
  onPress,
}: {
  node: Task;
  status?: string;
  waitingBlockers?: number | undefined;
  onPress: () => void;
}) {
  const run = nodeRun(node);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[node.title, run ? runLabel(run, waitingBlockers) : status]
        .filter(Boolean)
        .join(" · ")}
      onPress={onPress}
      className="min-h-[44px] flex-row items-center gap-2 rounded-xl bg-secondary px-3 py-3 active:opacity-70"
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
      <SymbolView name="chevron.right" size={13} tintColorClassName="accent-foreground-muted" />
    </Pressable>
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
  const now = useNowMinuteMs();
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
        onPress={() => setOpen(!open)}
      >
        <Text className="shrink text-sm font-t3-medium text-foreground">{title}</Text>
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={13}
          tintColorClassName="accent-foreground-muted"
        />
      </Pressable>
      {open ? <Field label={gt`Find a task`} value={filter} onChange={setFilter} /> : null}
      {rows.map(({ item: node, ranges, hint }) => {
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
      })}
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
function Detail({ title, body }: { title: string; body: string }) {
  return (
    <View className="gap-1">
      <Text className="text-xs font-t3-medium text-foreground-muted">{title}</Text>
      <TaskMarkdown text={body} />
    </View>
  );
}
function ReportViewer({ node, environmentId }: { node: Task; environmentId: EnvironmentId }) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    focusEnvironment.graphReport({ environmentId, input: { environmentId, nodeId: node.id } }),
  );
  const report = query.data;
  const [full, setFull] = useState(false);
  const markdown =
    (report && (!full && report.tier !== "1m" ? report.summary : report.body)) ||
    node.reportSummary;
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
      {markdown ? <TaskMarkdown text={markdown} /> : null}
      {report?.verifiedStatus ? <Detail title={gt`Verified`} body={report.verifiedStatus} /> : null}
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
  onPress,
}: {
  label: string;
  tone?: "primary" | "secondary";
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      accessibilityState={{ disabled }}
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

function NativeInspector({
  node,
  index,
  nesting,
  actions,
}: {
  node: Task;
  index: GraphIndex;
  nesting: TaskNesting;
  actions: Actions;
}) {
  const gt = useGT();
  const m = useMessages();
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
  const prompt = draft?.prompt ?? node.starterPrompt ?? "";
  const changed = prompt !== (node.starterPrompt ?? "");
  const obsolete = changed && draft?.revision !== node.revision;
  const projects = useProjects().filter((p) => p.environmentId === environmentId && !p.archivedAt);
  const projectId = matchTaskProject(node.project, projects, chosen);
  const leverage = leverageLabel(node, index, m);
  const factory = linkedFactoryProgress(node, index);
  const blockers = openBlockers(node, index, nesting).length;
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
  const slot = lineupCandidate(node, index.primaryOwner) ? lineupState(node, lineup.roster) : null;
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
        : { action: "start" as const, starterPrompt: prompt.trim() || null }),
      ...(projectId ? { projectId } : {}),
    });
    if (result?.threadId)
      actions.open(
        { environmentId: result.environmentId, threadId: result.threadId },
        result.draft,
      );
  };
  const links = [...(index.incoming.get(node.id) ?? []), ...(index.outgoing.get(node.id) ?? [])];
  const workspace =
    projects.length > 1 ? (
      <ChoiceRow
        label={gt`Agent workspace`}
        choices={projects.map((p) => ({ id: p.id, label: p.title }))}
        value={projectId}
        onSelect={setChosen}
      />
    ) : null;
  const alternatives = [...index.tasks.values()].filter(
    (n) => n.id !== node.id && !teammate(n, index) && taskBand(n) !== "completed",
  );
  const run = nodeRun(node);
  const statusOnly = !!run && showTaskStatus(run);
  const ready = run?.state === "ready" || run?.state === "unstarted";
  const activeChat = run && currentChat(run, environmentId);
  const canStart =
    !owner &&
    !readOnly &&
    !done &&
    !parked &&
    (ready || (!run?.state && !node.execution?.threadId && !node.threadId));
  const resume = !readOnly && !run?.state && graphResumeInput(environmentId, node);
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
    ) : !owner && !statusOnly && (activeChat || node.execution?.threadId || node.threadId) ? (
      <Button
        label={gt`Open agent chat`}
        icon="bubble.left"
        fullWidth
        disabled={!!resume && actions.disabled}
        onPress={async () => {
          if (resume && !(await actions.submit(resume))) return;
          if (activeChat) return actions.open(activeChat);
          const workerThreadId = node.execution?.threadId ?? node.threadId;
          if (workerThreadId)
            actions.open({
              environmentId: node.execution?.environmentId ?? node.environmentId ?? environmentId,
              threadId: workerThreadId,
            });
        }}
      />
    ) : canStart ? (
      <>
        <Text className="text-center text-xs text-foreground-muted">
          {node.blockedBy.length
            ? gt`Finish the prerequisites first.`
            : prompt.trim()
              ? gt`Sends the prompt and context.`
              : gt`Opens a draft for you to send.`}
        </Text>
        <Button
          label={phase === "starting" ? gt`Resume start` : gt`Start agent`}
          tone="primary"
          fullWidth
          onPress={() => void start()}
          disabled={disabled || obsolete || node.blockedBy.length > 0}
        />
      </>
    ) : null;
  const originChat =
    node.origin?.threadId &&
    node.origin.threadId !== (node.execution?.threadId ?? node.threadId) ? (
      <Button
        label={node.origin.kind === "incident" ? gt`Open War Room` : gt`Open origin chat`}
        icon="bubble.left"
        fullWidth
        onPress={() =>
          actions.open({
            environmentId:
              (node.origin?.environmentId as EnvironmentId | undefined) ?? environmentId,
            threadId: node.origin?.threadId as import("@t3tools/contracts/baseSchemas").ThreadId,
          })
        }
      />
    ) : node.origin?.kind === "system" || node.origin?.kind === "legacy" ? (
      <Text className="text-center text-xs text-foreground-muted">
        {node.origin.kind === "system" ? gt`Automated task` : gt`Origin not recorded`}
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
          <BarButton
            label={gt`Mark done`}
            tone={canStart ? "secondary" : "primary"}
            disabled={disabled}
            onPress={() => act("done")}
          />
        </View>
      </>
    ) : null;
  return (
    <Body
      footer={
        go || lifecycle ? (
          <>
            {lifecycle}
            {go}
            {originChat}
          </>
        ) : undefined
      }
    >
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
            run?.state ? null : progressDetail(node, true),
            canMoveDomain ? null : taskDomainLabel(domain, m),
            leverage,
            inPipeline(node) ? gt`Factory` : node.project,
            node.doneAt ? focusTime(node.doneAt, true) : null,
          ]
            .filter(Boolean)
            .join("  ·  ")}
        </Text>
        {slotStatus ? (
          <Text className="self-start rounded-full bg-secondary px-2 py-0.5 text-xs font-t3-medium text-foreground">
            {slotStatus}
          </Text>
        ) : null}
      </View>
      {run ? (
        <FactoryTaskDetails
          task={run}
          environmentId={environmentId}
          busy={disabled}
          readOnly={readOnly}
          waitingBlockers={isDependencyWaitingTask(node, blockers) ? blockers : undefined}
          node={node}
          index={index}
          teammate={owner}
          findTitle={(id) => {
            const other = index.tasks.get(id);
            return other && landmark(other);
          }}
          links={taskNeighbors(
            node,
            (id) => index.tasks.get(id),
            openBlockers(node, index, nesting),
          )}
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
          {subtasks.map((subtask) => {
            const waits = openBlockers(subtask, index, nesting).length;
            const subtaskPhase = taskPhase(subtask, waits > 0);
            const waitingBlockers = isDependencyWaitingTask(subtask, waits) ? waits : undefined;
            return (
              <TaskLink
                key={subtask.id}
                node={subtask}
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
                onPress={() => actions.pick(subtask.id)}
              />
            );
          })}
        </View>
      ) : null}
      {factory ? (
        <View className="gap-2">
          <View className="flex-row items-center justify-between gap-2">
            <Text className="text-xs font-t3-medium text-foreground-muted">{gt`Linked Factory work`}</Text>
            <FactoryProgress progress={factory} />
          </View>
          {/* Opening a Factory task switches the graph to the Factory tab. */}
          {factory.nodes.map((linked) => (
            <TaskLink
              key={linked.id}
              node={linked}
              status={phaseLabel(taskPhase(linked), m)}
              onPress={() => actions.pick(linked.id)}
            />
          ))}
        </View>
      ) : null}
      {!ready && node.description ? (
        <Detail title={gt`Description`} body={node.description} />
      ) : null}
      {!ready && node.acceptance ? (
        <Detail title={gt`Acceptance criteria`} body={node.acceptance} />
      ) : null}
      {node.reportRef || node.reportSummary || ((done || phase === "review") && node.threadId) ? (
        <ReportViewer node={node} environmentId={environmentId} />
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
          <Detail title={gt`Starter prompt`} body={prompt} />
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
          />
          {changed ? (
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
          {showContext ? <TaskMarkdown text={node.contextPacket} /> : null}
        </View>
      ) : null}
      {canStart ? workspace : null}
      {links.map((edge) => {
        const upstream = edge.to === node.id;
        const other = index.tasks.get(upstream ? edge.from : edge.to);
        const source = index.tasks.get(edge.from);
        if (!other || !source) return null;
        // The agent graph above already draws the unfinished ones.
        if (run && !editLinks && edge.kind === "blocks" && taskBand(other) !== "completed")
          return null;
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
            <TaskLink node={other} onPress={() => actions.pick(other.id)} />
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
      })}
      {!readOnly && !done ? (
        <>
          <Button
            label={editLinks ? gt`Finish editing` : gt`Edit links`}
            size="compact"
            tone="text"
            onPress={() => setEditLinks(!editLinks)}
          />
          {editLinks ? (
            <View className="gap-2">
              {(["depends", "blocks", "parent", "retires"] as const).map((relation) => {
                if (relation === "parent" && node.parentId) return null;
                const kind = relation === "depends" ? "blocks" : relation;
                const title =
                  relation === "depends"
                    ? gt`Depends on`
                    : relation === "blocks"
                      ? "Unlocks"
                      : relation === "parent"
                        ? gt`Parent`
                        : gt`Retires`;
                return (
                  <TaskChoices
                    key={relation}
                    title={title}
                    selected={[]}
                    options={alternatives.filter(
                      (n) =>
                        !links.some(
                          (l) =>
                            l.kind === kind &&
                            (relation === "depends" ? l.from === n.id : l.to === n.id),
                        ),
                    )}
                    onSelect={(id) => {
                      const parent = index.tasks.get(id);
                      if (!parent) return;
                      const source = relation === "depends" ? parent : node;
                      void actions.submit({
                        ...graphSubject(environmentId, source),
                        action: "link",
                        edgeKind: kind,
                        targetNodeId: relation === "depends" ? node.id : id,
                      });
                    }}
                  />
                );
              })}
            </View>
          ) : null}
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
