import { useAtomValue } from "@effect/atom-react";
import {
  StackActions,
  useNavigation,
  useIsFocused,
  usePreventRemove,
  type StaticScreenProps,
} from "@react-navigation/native";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  focusTime,
  rosterHasOpenSlot,
  selectFocus,
  taskRosterKey,
  type FocusRoster,
} from "@t3tools/client-runtime/state/focus";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  bandLabel,
  connectorTileHeight,
  domainCounts,
  factoryClusters,
  visibleConnectorTiles,
  graphIndex,
  graphLayers,
  graphLayout,
  graphSubject,
  initialGraphFilter,
  landmark,
  leverageLabel,
  linkedFactoryLabel,
  linkedFactoryProgress,
  matchTaskProject,
  phaseLabel,
  revealFilter,
  taskBand,
  teammate,
  taskPriorities,
  taskChain,
  taskIcon,
  taskCardLabel,
  taskDomainLabel,
  taskKindLabel,
  taskPhase,
  taskPreview,
  type GraphIndex,
  type Task,
  type GraphFilter,
} from "@t3tools/client-runtime/state/task-graph";
import {
  AuthOrchestrationOperateScope,
  taskDomain,
  type EnvironmentId,
  type FactoryGraphAction,
  type FactoryGraphActionResult,
  type FactoryGraphResponse,
  type ProjectId,
  type ScopedThreadRef,
  type TaskDomain,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, ScrollView, View, type TextInputInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Path } from "react-native-svg";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { SearchField } from "../../components/ui/SearchField";
import { useHardwareKeyboardCommand } from "../keyboard/hardwareKeyboardCommands";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { useResolveClassNames } from "uniwind";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { uuidv4 } from "../../lib/uuid";
import { TaskMarkdown } from "./TaskMarkdown";
import { useProjects } from "../../state/entities";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { steadyFocusThreadShellsAtom } from "../../state/threads";
import { RosterStepper } from "./ThreadFocus";
import { useFactoryRoster, type FactoryRosterControls } from "./useFactoryRoster";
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

const colorOf = (style: ReturnType<typeof useResolveClassNames>) =>
  String((StyleSheet.flatten(style) as Record<string, unknown>).color ?? "transparent");

type GraphTarget = {
  readonly explicit?: boolean;
  readonly environmentId: EnvironmentId;
  readonly nodeId?: string;
};
type Creation =
  | { kind: "create"; domain: TaskDomain }
  | { kind: "attach_child" | "add_followup"; parent: Task; domain: TaskDomain };
interface Actions {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly readOnly: boolean;
  readonly submit: (input: FactoryGraphAction) => Promise<FactoryGraphActionResult | null>;
  readonly pick: (id: string | null) => void;
  readonly create: (intent: Creation) => void;
  readonly open: (ref: ScopedThreadRef, draft?: string) => void;
  /** The Factory lineup as dealt across every chat and task, with its controls. */
  readonly lineup: FactoryRosterControls & { readonly roster: FocusRoster };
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
  const [anchor, setAnchor] = useState<string | null>(nodeId ?? null);
  const [creation, setCreation] = useState<Creation | null>(null);
  const [filter, setFilter] = useState<GraphFilter>(initialGraphFilter);
  const [intake, setIntake] = useState(false);
  const openThread = useOpenLinkedThread();
  const data = query.data;
  const index = data ? graphIndex(data) : null;
  const task = selected ? index?.tasks.get(selected) : null;
  // Opening a task from Chats, or a linked Factory prerequisite, switches to the task's own tab.
  const [revealed, setRevealed] = useState<string | null>(null);
  if (index && task && revealed !== task.id) {
    setRevealed(task.id);
    const next = revealFilter(task, index, filter);
    if (next !== filter) setFilter(next);
  }
  const readOnly =
    !canOperate || server?.status !== "live" || data?.sources.checkin.status !== "fresh";
  const back = () => {
    if (creation) setCreation(null);
    else if (selected) setSelected(null);
    else if (intake) setIntake(false);
    else if (navigation.canGoBack()) navigation.goBack();
  };
  usePreventRemove(!!(creation || selected || intake), back);
  const lineupControls = useFactoryRoster(environmentId);
  const lineupThreads = useAtomValue(steadyFocusThreadShellsAtom);
  // Only snooze wake-ups read the clock, and the thread list owns those.
  const [lineupNow] = useState(() => new Date().toISOString());
  const { roster } = selectFocus({
    servers,
    threads: lineupThreads,
    roster: lineupControls.settings,
    now: lineupNow,
  });
  const actions: Actions = {
    environmentId,
    lineup: { ...lineupControls, roster },
    readOnly,
    disabled: busy || readOnly,
    pick: (id) => {
      setSelected(id);
      setFeedback(null);
      if (id) {
        setIntake(false);
        setAnchor(id);
      }
    },
    create: (intent) => {
      setCreation(intent);
      setFeedback(null);
    },
    open: (ref, draft) => {
      const key = scopedThreadKey(ref);
      if (draft && isComposerDraftEmpty(getComposerDraftSnapshot(key)))
        setComposerDraftText(key, draft);
      if (navigation.isFocused()) openThread(ref);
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
            : gt`Couldn’t confirm the task update. Check the latest graph.`,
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
        ? gt`Add blocking child`
        : gt`Add follow-up`
    : task
      ? gt`Task details`
      : intake
        ? gt`Intake`
        : gt`Graph`;
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={label}
        subtitle={labels.get(environmentId)}
        guardBack={!!(selected || creation || intake)}
        onBack={back}
      />
      <ScreenContent surface="canvas">
        {!data || !index ? (
          <View className="flex-1 items-center justify-center gap-3 px-6">
            <Text className="text-center text-foreground-muted">
              {query.error ??
                (server ? gt`Loading tasks…` : gt`Connect to this server to open its graph.`)}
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
            ) : task ? (
              <NativeInspector key={task.id} node={task} actions={actions} index={index} />
            ) : intake ? (
              <Body>
                <Text className="text-sm text-foreground-muted">
                  {data.intakeCount
                    ? gt`Plan Triage sorts incoming tasks and handoffs into the graph.`
                    : gt`Nothing waiting for triage.`}
                </Text>
                <Button
                  label={gt`Run Plan Triage`}
                  tone="primary"
                  fullWidth
                  disabled={!data.intakeCount || actions.disabled}
                  onPress={() =>
                    void actions.submit({ action: "triage", environmentId, requestId: uuidv4() })
                  }
                />
                {data.nodes
                  .filter((n) => n.triageState === "intake")
                  .map((n) => (
                    <TaskLink key={n.id} node={n} onPress={() => actions.pick(n.id)} />
                  ))}
              </Body>
            ) : (
              <NativeGraph
                anchor={anchor}
                data={data}
                index={index}
                actions={actions}
                filter={filter}
                onFilter={setFilter}
                onIntake={() => setIntake(true)}
                onRefresh={query.refresh}
                refreshing={query.isPending}
                machines={servers.map((s) => ({
                  id: s.environmentId,
                  label: labels.get(s.environmentId) ?? s.environmentId,
                }))}
                onMachine={(id) =>
                  navigation.dispatch(
                    StackActions.push("TaskGraph", { environmentId: id, explicit: true }),
                  )
                }
              />
            )}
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

function NativeGraph({
  anchor,
  data,
  index,
  actions,
  filter,
  onFilter,
  onIntake,
  onRefresh,
  refreshing,
  machines,
  onMachine,
}: {
  anchor: string | null;
  data: FactoryGraphResponse;
  index: GraphIndex;
  actions: Actions;
  filter: GraphFilter;
  onFilter: (f: GraphFilter) => void;
  onIntake: () => void;
  onRefresh: () => void;
  refreshing: boolean;
  machines: readonly { id: EnvironmentId; label: string }[];
  onMachine: (id: EnvironmentId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const primary = colorOf(useResolveClassNames("text-primary"));
  const foreground = colorOf(useResolveClassNames("text-foreground"));
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [trace, setTrace] = useState<string | null>(null);
  const [away, setAway] = useState(false);
  const [topTile, setTopTile] = useState(0);
  const ref = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const positioned = useRef(false);
  const search = useRef<TextInputInstance>(null);
  const focused = useIsFocused();
  useHardwareKeyboardCommand(focused ? ["graphSearch", "focusSearch"] : [], () =>
    search.current?.focus(),
  );
  const query = filter.query ?? "";
  const domains = ["factory", "personal"] as const satisfies readonly TaskDomain[];
  const scope = filter.domainScope;
  const other: TaskDomain = scope === "factory" ? "personal" : "factory";
  const counts = domainCounts(index, filter);
  const clusters = scope === "factory" ? factoryClusters(index, filter) : [];
  const filtered =
    !!query.trim() ||
    filter.coreOnly ||
    !filter.includeParked ||
    (scope === "factory" && !!filter.cluster);
  const label = gt`Search tasks…`;
  const layout = graphLayout(graphLayers(data, index, filter), index, size.width, {
    compact: true,
  });
  const chain = taskChain(index, trace);
  const tiles = visibleConnectorTiles(layout, size.height, topTile);
  const hasNow = layout.bands.some(
    (b) => b.band === "p0" || b.band === "p1" || b.band === "upcoming",
  );
  const jump = () =>
    ref.current?.scrollTo({ y: Math.max(0, layout.now - size.height * 0.22), animated: true });
  return (
    <View className="flex-1">
      <View className="gap-1 px-3 pt-1 pb-1.5">
        {machines.length > 1 ? (
          <ChoiceRow
            inline
            label={gt`Server`}
            choices={machines}
            value={data.environmentId}
            onSelect={onMachine}
          />
        ) : null}
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <Button
            label={gt`Intake (${{ count: data.intakeCount }})`}
            size="compact"
            onPress={onIntake}
          />
          {filter.domainScope === "factory" ? (
            <View className="min-w-[56px] flex-1 flex-row items-center justify-center gap-1">
              <Text
                numberOfLines={1}
                className="shrink text-xs text-foreground-muted"
                style={{ fontVariant: ["tabular-nums"] }}
              >
                {gt`Lineup ${{ filled: actions.lineup.roster.filled }}/${{ size: actions.lineup.roster.size }}`}
              </Text>
              {actions.readOnly ? null : (
                <RosterStepper
                  size={actions.lineup.roster.size}
                  onResize={(delta) => actions.lineup.resize(delta, actions.lineup.roster)}
                />
              )}
            </View>
          ) : null}
          {actions.readOnly ? (
            <Text className="text-sm text-foreground-muted">{gt`Read only`}</Text>
          ) : (
            <Button
              label={gt`New task`}
              icon="plus"
              size="compact"
              tone="primary"
              onPress={() => actions.create({ kind: "create", domain: filter.domainScope })}
            />
          )}
        </View>
        <SegmentedControl
          role="tab"
          options={domains.map((value) => ({
            value,
            label: taskDomainLabel(value, m) + "  " + counts[value],
            accessibilityLabel: gt`${{ domain: taskDomainLabel(value, m) }}, ${{ count: counts[value] }} open`,
          }))}
          selected={scope}
          onSelect={(domainScope) => {
            if (domainScope === scope) return;
            setTrace(null);
            positioned.current = false;
            onFilter({ ...filter, domainScope, cluster: null });
          }}
        />
        <View className="flex-row">
          <SearchField
            inputRef={search}
            autoFocus={false}
            accessibilityLabel={label}
            clearAccessibilityLabel={gt`Clear search`}
            placeholder={label}
            value={query}
            onChangeText={(text) => {
              setTrace(null);
              onFilter({ ...filter, query: text });
              if (text.trim()) ref.current?.scrollTo({ y: 0, animated: false });
              else positioned.current = false;
            }}
          />
        </View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <View className="flex-row items-center gap-2">
            <Chip
              role="radio"
              label={gt`All`}
              checked={!filter.coreOnly}
              onPress={() => onFilter({ ...filter, coreOnly: false })}
            />
            <Chip
              role="radio"
              label={gt`Core & goals`}
              checked={filter.coreOnly}
              onPress={() => onFilter({ ...filter, coreOnly: true })}
            />
            <View className="h-5 w-px bg-border" />
            <Chip
              role="checkbox"
              label={gt`All owners`}
              checked={filter.allOwners}
              onPress={() => onFilter({ ...filter, allOwners: !filter.allOwners })}
            />
            <Chip
              role="checkbox"
              label={gt`Parked`}
              checked={filter.includeParked}
              onPress={() => onFilter({ ...filter, includeParked: !filter.includeParked })}
            />
            {clusters.length ? (
              <>
                <View className="h-5 w-px bg-border" />
                {clusters.map(({ name, count }) => {
                  const active = filter.cluster?.trim().toLowerCase() === name.toLowerCase();
                  return (
                    <Chip
                      key={name.toLowerCase()}
                      role="checkbox"
                      label={name + "  " + count}
                      accessibilityLabel={gt`Cluster ${{ name }}, ${{ count }} tasks`}
                      checked={active}
                      onPress={() => onFilter({ ...filter, cluster: active ? null : name })}
                    />
                  );
                })}
              </>
            ) : null}
          </View>
        </ScrollView>
      </View>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        ref={ref}
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{
          paddingBottom: insets.bottom + 16,
          paddingTop: query.trim()
            ? Math.max(0, (size.height - layout.height - insets.bottom - 16) / 2)
            : 0,
        }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        onLayout={(e) =>
          setSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })
        }
        onContentSizeChange={() => {
          if (!positioned.current && size.width && layout.cards.size) {
            positioned.current = true;
            const previous = anchor ? layout.cards.get(anchor) : undefined;
            if (previous)
              ref.current?.scrollTo({
                y: Math.max(0, previous.y + (previous.height - size.height) / 2),
                animated: false,
              });
            else if (!query.trim()) jump();
          }
        }}
        scrollEventThrottle={32}
        onScroll={(e) => {
          const y = e.nativeEvent.contentOffset.y;
          setTopTile(Math.max(0, Math.floor(y / connectorTileHeight)));
          setAway(layout.now + 64 < y || layout.now > y + size.height - 96);
        }}
      >
        {!layout.cards.size ? (
          <View className="items-center gap-3 p-5">
            <Text className="text-center text-sm text-foreground-muted">
              {filtered
                ? gt`No tasks match these filters.`
                : scope === "factory"
                  ? gt`No Factory tasks here yet.`
                  : gt`No Personal goals or tasks here yet.`}
            </Text>
            {filtered ? (
              <Button
                size="compact"
                label={gt`Show all tasks`}
                onPress={() => onFilter({ ...initialGraphFilter, domainScope: scope })}
              />
            ) : null}
            {counts[other] ? (
              <Button
                size="compact"
                label={
                  other === "personal"
                    ? gt`Show Personal (${{ count: counts.personal }})`
                    : gt`Show Factory (${{ count: counts.factory }})`
                }
                onPress={() => onFilter({ ...filter, domainScope: other, cluster: null })}
              />
            ) : null}
          </View>
        ) : null}
        {size.width > 0 ? (
          <View style={{ height: layout.height, width: layout.width }}>
            {tiles.map(({ top, height, connectors }) => (
              <Svg
                key={top}
                width={size.width}
                height={height}
                viewBox={`0 ${top} ${size.width} ${height}`}
                style={{ position: "absolute", top }}
                pointerEvents="none"
              >
                {connectors.map((c) => {
                  const lit = chain.edges.has(c.key);
                  return (
                    <Path
                      key={c.key}
                      d={c.path}
                      stroke={lit ? primary : foreground}
                      strokeWidth={lit ? 2 : 1.3}
                      opacity={lit ? 1 : 0.28}
                      fill="none"
                    />
                  );
                })}
                {connectors.map((c) => (
                  <Circle
                    key={c.key}
                    cx={c.end.x}
                    cy={c.end.y}
                    r={3}
                    fill={chain.edges.has(c.key) ? primary : foreground}
                    opacity={chain.edges.has(c.key) ? 1 : 0.4}
                  />
                ))}
              </Svg>
            ))}
            {layout.bands.map(({ band, count, y }) => (
              <View
                key={band}
                style={{ top: y }}
                className="absolute inset-x-5 h-10 flex-row items-center gap-2"
              >
                <Text
                  className={cn(
                    "font-t3-medium text-sm text-foreground",
                    band === "completed" && "text-adaptive-emerald-700-300",
                  )}
                >
                  {band === "p0"
                    ? "P0 · "
                    : band === "p1"
                      ? "P1 · "
                      : band === "upcoming"
                        ? "P2+ · "
                        : ""}
                  {bandLabel(band, m)}
                </Text>
                <Text className="text-xs text-foreground-muted">{count}</Text>
              </View>
            ))}
            {[...layout.cards.values()].map(({ node, x, y, width, height }) => {
              const owner = teammate(node, index);
              const done = taskBand(node) === "completed";
              const phase = taskPhase(node);
              const busy = phase === "working" || phase === "starting" || phase === "proving";
              const singleton = !index.incoming.has(node.id) && !index.outgoing.has(node.id);
              const leverage = leverageLabel(node, index, m);
              const factory = done ? null : linkedFactoryProgress(node, index);
              const cluster = taskDomain(node) === "factory" ? node.project?.trim() : null;
              return (
                <Pressable
                  key={node.id}
                  accessibilityRole="button"
                  accessibilityLabel={[
                    node.title,
                    cluster,
                    factory ? linkedFactoryLabel(factory, m) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  accessibilityHint={gt`Hold to highlight dependencies.`}
                  onPress={() => actions.pick(node.id)}
                  onLongPress={() => setTrace(node.id)}
                  onPressOut={() => setTrace(null)}
                  style={{ top: y, left: x, width, height }}
                  className={cn(
                    "absolute justify-between overflow-hidden rounded-2xl border border-border bg-card px-3 py-2 active:bg-secondary",
                    done && "border-adaptive-emerald-700-300/40",
                    owner &&
                      "border-dashed border-adaptive-amber-700-300/60 bg-adaptive-amber-700-300/10",
                    chain.nodes.has(node.id) && "border-primary",
                    trace && !chain.nodes.has(node.id) && "opacity-75",
                  )}
                >
                  <View className="flex-row items-center gap-2">
                    <SymbolView
                      name={taskSymbols[taskIcon(node, singleton)]}
                      size={15}
                      tintColorClassName="accent-foreground-muted"
                    />
                    <Text
                      numberOfLines={1}
                      className="min-w-0 flex-1 text-xs text-foreground-muted"
                    >
                      {done
                        ? focusTime(node.doneAt ?? node.updatedAt, true)
                        : taskCardLabel(node, singleton, m)}
                    </Text>
                    {done && (node.reportRef || node.reportSummary) ? (
                      <Text
                        numberOfLines={1}
                        className="shrink text-xs text-adaptive-emerald-700-300"
                      >{gt`Report`}</Text>
                    ) : null}
                    {owner ? <OwnerPill owner={owner} /> : null}
                    {node.mode === "ship" ? (
                      <Text
                        numberOfLines={1}
                        className="max-w-[40%] rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary-text"
                      >{gt`Auto-ship`}</Text>
                    ) : null}
                    {!done && actions.lineup.roster.keys.has(taskRosterKey(node.id)) ? (
                      <Text
                        numberOfLines={1}
                        className="max-w-[35%] rounded-full border border-border px-2 py-0.5 text-xs text-foreground-muted"
                      >{gt`In lineup`}</Text>
                    ) : null}
                    {busy ? (
                      <AppActivityIndicator size="small" colorClassName="accent-primary" />
                    ) : null}
                    {!owner && node.threadId ? (
                      <SymbolView
                        name="bubble.left"
                        size={14}
                        tintColorClassName={
                          phase === "review" ? "accent-adaptive-emerald-700-300" : "accent-primary"
                        }
                      />
                    ) : null}
                  </View>
                  <Text
                    numberOfLines={2}
                    className="text-base leading-5 font-t3-bold text-foreground"
                  >
                    {landmark(node)}
                  </Text>
                  {!done ? (
                    <Text numberOfLines={2} className="text-xs text-foreground-muted">
                      {taskPreview(node)}
                    </Text>
                  ) : null}
                  <View className="flex-row items-center justify-between gap-1">
                    <Text
                      numberOfLines={1}
                      className={cn(
                        "shrink text-xs font-t3-medium text-foreground-muted",
                        phase === "blocked" && "text-warning-foreground",
                        phase === "working" && "text-primary-text",
                        (phase === "review" || done) && "text-adaptive-emerald-700-300",
                      )}
                    >
                      {phaseLabel(phase, m)}
                    </Text>
                    {factory ? (
                      <FactoryProgress progress={factory} />
                    ) : cluster && !(leverage && width < 244) ? (
                      <Text
                        numberOfLines={1}
                        className="ml-auto max-w-[40%] overflow-hidden rounded-full border border-border px-1.5 text-xs text-foreground-muted"
                      >
                        {cluster}
                      </Text>
                    ) : null}
                    {leverage ? (
                      <Text numberOfLines={1} className="max-w-[48%] text-xs text-foreground-muted">
                        {width < 244 || factory || cluster ? "↳ " + node.unlocksCount : leverage}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </ScrollView>
      {hasNow && away ? (
        <View
          className="absolute inset-x-0 items-center"
          style={{ bottom: insets.bottom + 16 }}
          pointerEvents="box-none"
        >
          <View>
            <Button onPress={jump} size="compact" label={gt`Jump to Now`} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** A 44dp pill that is one of a set (radio) or an independent filter (checkbox). */
function Chip({
  role,
  label,
  checked,
  disabled = false,
  accessibilityLabel,
  onPress,
}: {
  role: "radio" | "checkbox";
  label: string;
  accessibilityLabel?: string;
  checked: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      accessibilityState={{ checked, disabled }}
      className={cn(
        "min-h-[44px] min-w-[44px] flex-row items-center justify-center gap-1.5 rounded-full bg-secondary px-3.5 active:opacity-60",
        checked && "bg-primary/15",
        disabled && "opacity-50",
      )}
      onPress={onPress}
    >
      {role === "checkbox" ? (
        <SymbolView
          name={checked ? "checkmark.circle.fill" : "circle"}
          size={16}
          tintColorClassName={checked ? "accent-primary" : "accent-foreground-muted"}
        />
      ) : null}
      <Text
        className={checked ? "text-sm font-t3-medium text-primary-text" : "text-sm text-foreground"}
      >
        {label}
      </Text>
    </Pressable>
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
function TaskLink({ node, status, onPress }: { node: Task; status?: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={status ? node.title + " · " + status : undefined}
      onPress={onPress}
      className="min-h-[44px] flex-row items-center gap-2 rounded-xl bg-secondary px-3 py-3 active:opacity-70"
    >
      <SymbolView
        name={taskSymbols[taskIcon(node)]}
        size={16}
        tintColorClassName="accent-foreground-muted"
      />
      <Text className="min-w-0 flex-1 text-sm text-foreground">{node.title}</Text>
      {status ? (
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
      {options
        .filter(
          (o) =>
            selected.includes(o.id) ||
            (open && o.title.toLowerCase().includes(filter.trim().toLowerCase())),
        )
        .map((node) => (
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
            <Text className="shrink text-sm text-foreground">{node.title}</Text>
          </Pressable>
        ))}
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
            title={gt`Blocks`}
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
  actions,
}: {
  node: Task;
  index: GraphIndex;
  actions: Actions;
}) {
  const gt = useGT();
  const m = useMessages();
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
  const phase = taskPhase(node);
  const done = phase === "completed";
  const parked = node.triageState === "parked";
  const act = (
    action: "accept_prereqs" | "park" | "unpark" | "promote" | "cram" | "uncram" | "done",
  ) => void actions.submit({ ...subject, action });
  const crammed = Boolean(node.crammedAt);
  const queued = Boolean(node.queueTopAt);
  // Shown to every viewer, since a read-only one has no buttons to read the state from.
  const domain = taskDomain(node);
  // The lineup covers live Factory work. A personal task keeps its own cram.
  const { lineup } = actions;
  const rosterKey = taskRosterKey(node.id);
  const inLineup = domain === "factory" && lineup.roster.keys.has(rosterKey);
  const offLineup = domain === "factory" && lineup.roster.offKeys.has(rosterKey);
  const lineupOpen = rosterHasOpenSlot(lineup.roster);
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
    if (result?.threadId) actions.open({ environmentId, threadId: result.threadId }, result.draft);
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
  const canStart = !owner && !node.threadId && !readOnly && !done && !parked;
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
    ) : !owner && node.threadId ? (
      <Button
        label={gt`Open agent chat`}
        icon="bubble.left"
        fullWidth
        onPress={() => {
          if (node.threadId)
            actions.open({
              environmentId: node.environmentId ?? environmentId,
              threadId: node.threadId,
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
  const lifecycle =
    !done && !readOnly ? (
      <>
        {/* A row of their own, so four labels never share one phone-width row. */}
        {parked || node.kind === "errand" || node.kind === "incident" ? null : (
          <View className="flex-row gap-2">
            <BarButton
              disabled={disabled || queued}
              label={queued ? gt`Queued next` : gt`Queue next`}
              onPress={() => act("promote")}
            />
            {domain !== "factory" ? (
              <BarButton
                disabled={disabled}
                label={crammed ? gt`Uncram` : gt`Cram into Now`}
                onPress={() => act(crammed ? "uncram" : "cram")}
              />
            ) : inLineup ? (
              <BarButton label={gt`Remove from lineup`} onPress={() => lineup.remove(rosterKey)} />
            ) : offLineup ? (
              <BarButton
                disabled={!lineupOpen}
                label={
                  lineupOpen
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
              label={parked ? gt`Unpark` : gt`Park / Snooze`}
              disabled={disabled}
              onPress={() => act(parked ? "unpark" : "park")}
            />
          ) : null}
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
              node.mode === "ship" ? gt`Auto-ship` : gt`Review first`,
            ].join("  ·  ")}
          </Text>
          {owner ? <OwnerPill owner={owner} /> : null}
        </View>
        <Text className="font-t3-bold text-xl text-foreground">{landmark(node)}</Text>
        {landmark(node) !== node.title ? (
          <Text className="text-sm text-foreground-muted">{node.title}</Text>
        ) : null}
        <Text className="text-sm text-foreground-muted">
          {[
            phaseLabel(phase, m),
            canMoveDomain ? null : taskDomainLabel(domain, m),
            leverage,
            node.project,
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
                    void actions.submit({ ...subject, action: "set_domain", domain: next });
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
      {node.description ? <Detail title={gt`Description`} body={node.description} /> : null}
      {node.acceptance ? <Detail title={gt`Acceptance criteria`} body={node.acceptance} /> : null}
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
                      ? gt`Blocks`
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
              label={gt`Add blocking child`}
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
