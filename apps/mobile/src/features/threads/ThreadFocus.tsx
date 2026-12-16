import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  customerWatchSummary,
  defaultFocusExpansion,
  focusBadgeLabel,
  focusRowLabel,
  focusTime,
  focusCountdown,
  rosterHasOpenSlot,
  selectCustomerWatch,
  supportsFocus,
  taskPriorityTag,
  type FocusLane,
  type FocusMode,
  type FocusShelf,
  type FocusTaskRow,
  type FocusThreadRow,
  type CustomerWatchItem,
} from "@t3tools/client-runtime/state/focus";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { OpenThread } from "../home/HostPressurePill";
import type { EnvironmentId } from "@t3tools/contracts";
import { MAX_FACTORY_ROSTER_SIZE, MIN_FACTORY_ROSTER_SIZE } from "@t3tools/contracts/settings";
import { AsyncResult, Atom } from "effect/reactivity";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { steadyFocusThreadShellsAtom } from "../../state/threads";
import { useSidebarRowThreadKey } from "./useSidebarRowThreadKey";
import { useGT, useMessages } from "gt-react-native";
import { workflowOneLine } from "@t3tools/client-runtime/workflows";
import { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { appAtomRegistry } from "../../state/atom-registry";
import { useNowMinuteMs } from "../../lib/clock";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  getComposerDraftSnapshot,
  isComposerDraftEmpty,
  setComposerDraftText,
} from "../../state/use-composer-drafts";
import { useFactoryRoster } from "./useFactoryRoster";
import { useIncidentActions } from "./useIncidentActions";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { ConnectionStatusDot } from "../connection/ConnectionStatusDot";
import { openSettings } from "../settings/settings-navigation";
import { TaskMarkdown } from "./TaskMarkdown";
import { TaskPriorityPill } from "./TaskPriorityPill";
import { ThreadShelfButton } from "./thread-list-v2-items";
import {
  FACTORY_RECENT_PAGE_COUNT,
  type FactoryRosterAction,
  type FactoryRowState,
  type FocusListItem,
  type PersonalTaskListItem,
} from "./threadListV2";

/** A queued row's pin, and where to clear a Check-In promotion that put it there. */
interface QueuePin {
  readonly rosterKey: string;
  readonly pinned: boolean;
  readonly promoted: boolean;
  readonly environmentId: EnvironmentId;
  readonly revision?: number | string | null;
}

const noThreads = Atom.make<readonly never[]>([]);
export function useThreadFocus(
  searchQuery: string,
  openThreadKey: string | null,
  environmentId: EnvironmentId | null,
) {
  const servers = useAtomValue(focusEnvironment.servers);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const preferred = useAtomValue(defaultGraphEnvironmentAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const [expanded, setExpanded] = useState(defaultFocusExpansion);
  const [tasksExpanded, setTasksExpanded] = useState(true);
  const [allTasksShown, setAllTasksShown] = useState(false);
  const [recentLimit, setRecentLimit] = useState(FACTORY_RECENT_PAGE_COUNT);
  const recentExpanded =
    AsyncResult.isSuccess(preferences) && preferences.value.factoryRecentExpanded === true;
  const available = supportsFocus(servers, environmentId) && searchQuery.trim() === "";
  const selected =
    AsyncResult.isSuccess(preferences) && preferences.value.threadListFocus === false
      ? "all"
      : "focus";
  const active = available && selected === "focus";
  useAtomMount(active ? focusEnvironment.mountRows : focusEnvironment.inactive);
  const allThreads = useAtomValue(active ? steadyFocusThreadShellsAtom : noThreads);
  const lineup = useFactoryRoster(environmentId ?? preferred);
  const ancestor = useSidebarRowThreadKey(openThreadKey);
  const direct =
    active &&
    openThreadKey &&
    servers.some((server) =>
      server.board?.needsYou.some((item) => scopedThreadKey(item) === openThreadKey),
    );
  /** Pins a queued row to the top, or clears its pin and any Check-In promotion behind it. */
  const toggleQueuePin = (pin: QueuePin) => {
    if (!pin.pinned) return lineup.pinToQueue(pin.rosterKey);
    void lineup.unpinFromQueue(
      pin.rosterKey,
      pin.promoted
        ? {
            environmentId: pin.environmentId,
            ...(typeof pin.revision === "number" ? { expectedRevision: pin.revision } : {}),
          }
        : undefined,
    );
  };
  return {
    available,
    environmentId: environmentId ?? preferred,
    explicit: environmentId !== null,
    selected,
    selectedThreadKey: direct ? openThreadKey : ancestor,
    layout: active
      ? {
          servers,
          expanded,
          allThreads,
          roster: lineup.settings,
          recent: { expanded: recentExpanded, limit: recentLimit },
        }
      : undefined,
    lineup,
    /** Unlocking a finished member is a removal: its chat moves on to Recently done. */
    changeRoster: (key: string, action: FactoryRosterAction) =>
      action === "add" ? lineup.add(key) : lineup.remove(key),
    toggleQueuePin,
    /** The same pin, for a queued chat's row. */
    pinQueueRow: (thread: EnvironmentThreadShell, key: string, factory: FactoryRowState) =>
      toggleQueuePin({
        rosterKey: key,
        pinned: factory.queuePinned,
        promoted: factory.queuePromoted,
        environmentId: thread.environmentId,
      }),
    toggleRecent: () => {
      setRecentLimit(FACTORY_RECENT_PAGE_COUNT);
      void save({
        transform: (current) => ({ factoryRecentExpanded: current.factoryRecentExpanded !== true }),
      });
    },
    showMoreRecent: () => setRecentLimit((limit) => limit + FACTORY_RECENT_PAGE_COUNT),
    // The Chats tab lists threads outside the Factory, under its ready personal tasks.
    chats: available && selected === "all" ? { servers, tasksExpanded, allTasksShown } : undefined,
    toggleTasks: () => setTasksExpanded((previous) => !previous),
    toggleAllTasks: () => setAllTasksShown((previous) => !previous),
    select: (value: FocusMode) =>
      void save({ transform: () => ({ threadListFocus: value === "focus" }) }),
    toggle: (lane: FocusLane | "extraBlocked") =>
      setExpanded((previous) => ({ ...previous, [lane]: !previous[lane] })),
  } as const;
}

export function ThreadFocusSwitch({
  focus,
  compact,
}: {
  focus: ReturnType<typeof useThreadFocus>;
  compact?: boolean;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const tone = useAtomValue(
    focusEnvironment.servers,
    (servers) => selectCustomerWatch(servers)[0]?.tone ?? null,
  );
  if (!focus.available) return null;
  return (
    <View className={cn("flex-row items-center gap-1 pb-1", compact ? "pr-1 pl-2.5" : "pr-2 pl-4")}>
      <SegmentedControl<FocusMode | "graph">
        className="min-w-0 flex-1"
        role="tab"
        size={compact ? "compact" : "default"}
        options={[
          { value: "focus", label: gt`Factory` },
          { value: "all", label: gt`Chats` },
          { value: "graph", label: gt`Graph` },
        ]}
        selected={focus.selected}
        onSelect={(v) => {
          if (v !== "graph") focus.select(v);
          else if (focus.environmentId)
            navigation.navigate("TaskGraph", {
              environmentId: focus.environmentId,
              explicit: focus.explicit,
            });
        }}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Customer Watch`}
        className="size-[44px] items-center justify-center rounded-full active:bg-secondary"
        onPress={() => navigation.navigate("CustomerWatch")}
      >
        <SymbolView
          name={tone === "red" || tone === "amber" ? "exclamationmark.shield" : "checkmark.shield"}
          size={20}
          tintColorClassName="accent-foreground-muted"
        />
        {tone ? (
          <View className="absolute top-1.5 right-1.5" pointerEvents="none">
            <ConnectionStatusDot
              state={tone === "red" ? "error" : tone === "amber" ? "connecting" : "connected"}
              size={6}
              pulse={tone === "amber"}
            />
          </View>
        ) : null}
      </Pressable>
    </View>
  );
}

function useShelfStatus() {
  const gt = useGT();
  return (shelf: FocusShelf) => {
    switch (shelf.status) {
      case "loading":
      case "unauthorized":
        return null;
      case "partial":
        return gt`Partial`;
      case "offline":
        return gt`Offline`;
      case "stale":
        return shelf.asOf ? gt`as of ${{ time: focusTime(shelf.asOf) }}` : gt`Offline`;
      case "live":
        return shelf.rows.length;
    }
  };
}

export function ThreadFocusShelf({
  item,
  focus,
  pane,
  ...actions
}: MobileActions & {
  item: FocusListItem;
  focus: ReturnType<typeof useThreadFocus>;
  pane: "screen" | "sidebar";
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const status = useShelfStatus();
  const { kind, view, expanded } = item;
  const onToggle = focus.toggle;
  if (kind === "empty") {
    const { environmentId, explicit } = focus;
    return (
      <View className="items-center gap-1 px-6 py-5">
        <Text className="text-center text-sm text-foreground-muted">
          {gt`Factory is clean. Triage tasks from Intake or open the Task Graph.`}
        </Text>
        {environmentId ? (
          <Pressable
            accessibilityRole="button"
            className="min-h-[44px] flex-row items-center justify-center gap-1.5 rounded-full px-4 active:bg-secondary"
            onPress={() => navigation.navigate("TaskGraph", { environmentId, explicit })}
          >
            <SymbolView
              name="arrow.triangle.branch"
              size={16}
              tintColorClassName="accent-primary-text"
            />
            <Text className="text-sm font-t3-medium text-primary-text">{gt`Open Graph`}</Text>
          </Pressable>
        ) : null}
      </View>
    );
  }
  if (kind === "actions")
    return (
      <View className="flex-row flex-wrap gap-2 px-2">
        {view.signIn.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            className="min-h-[44px] justify-center rounded-lg px-3 active:bg-secondary"
            onPress={() => {
              if (hasCloudPublicConfig()) navigation.navigate("SettingsAuth");
              else openSettings(navigation, "SettingsEnvironments");
            }}
          >
            <Text className="text-sm font-t3-medium text-foreground">{gt`Sign in`}</Text>
          </Pressable>
        ) : null}
        {view.retry.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            className="min-h-[44px] justify-center rounded-lg px-3 active:bg-secondary"
            onPress={() => {
              for (const id of view.retry) appAtomRegistry.refresh(focusEnvironment.board(id));
            }}
          >
            <Text className="text-sm font-t3-medium text-foreground">{gt`Retry`}</Text>
          </Pressable>
        ) : null}
      </View>
    );
  if (kind === "watch") return <MobileWatch items={view.watch} actions={actions} />;
  if (kind === "brief")
    return item.brief ? (
      <MobileBrief
        key={item.key}
        row={item.brief}
        actions={actions}
        // A member the user locked in keeps its slot after its chat settles, so release it too.
        onUnlock={
          item.brief.inRoster && focus.lineup.settings.locked.includes(item.brief.rosterKey)
            ? focus.lineup.remove
            : undefined
        }
      />
    ) : null;
  if (kind === "task")
    return item.task ? (
      <MobileTask
        key={item.key}
        row={item.task}
        pane={pane}
        actions={actions}
        rosterAction={
          item.task.inRoster ? "remove" : rosterHasOpenSlot(view.roster) ? "add" : undefined
        }
        onRosterAction={focus.changeRoster}
        onQueuePin={item.task.inRoster ? undefined : focus.toggleQueuePin}
      />
    ) : null;
  if (kind === "emptySlot") {
    const { environmentId, explicit } = focus;
    return (
      <View className={pane === "sidebar" ? "px-3" : "px-5"}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Empty slot. Pick a task in the Graph`}
          disabled={!environmentId}
          className="my-1 min-h-[44px] flex-row items-center gap-2 rounded-xl border border-dashed border-border px-3 active:opacity-60"
          onPress={() => {
            if (environmentId) navigation.navigate("TaskGraph", { environmentId, explicit });
          }}
        >
          <SymbolView name="plus" size={14} tintColorClassName="accent-foreground-muted" />
          <Text className="min-w-0 flex-1 text-sm text-foreground-muted">{gt`Empty slot`}</Text>
          <Text className="text-xs text-foreground-muted">{gt`Pick in Graph`}</Text>
          <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
        </Pressable>
      </View>
    );
  }
  if (kind === "recent")
    return (
      <ThreadShelfButton
        pane={pane}
        label={gt`Recently done`}
        accessibilityHint={
          item.recent?.expanded
            ? gt`Collapses the finished Factory chats.`
            : gt`Expands the finished Factory chats.`
        }
        count={`(${view.settled.length})`}
        expanded={item.recent?.expanded === true}
        onToggle={focus.toggleRecent}
      />
    );
  if (kind === "recentMore") {
    const hidden = view.settled.length - (item.recent?.limit ?? 0);
    return (
      <Pressable
        accessibilityRole="button"
        className={cn(
          "min-h-[44px] justify-center active:opacity-60",
          pane === "sidebar" ? "px-3" : "px-5",
        )}
        onPress={focus.showMoreRecent}
      >
        <Text className="text-xs text-foreground-muted">
          {gt`Show ${{ count: Math.min(hidden, FACTORY_RECENT_PAGE_COUNT) }} more`}
        </Text>
      </Pressable>
    );
  }
  if (kind === "waitingOn")
    return item.brief ? (
      <Text
        numberOfLines={2}
        className={cn(
          "-mt-1 pb-2 text-xs text-foreground-muted",
          pane === "sidebar" ? "px-3" : "px-5",
        )}
      >
        {focusRowLabel(item.brief, m)}
      </Text>
    ) : null;
  if (kind === "extraBlocked")
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: expanded.extraBlocked }}
        className="min-h-[44px] justify-center px-4 active:opacity-60"
        onPress={() => onToggle("extraBlocked")}
      >
        <Text className="text-foreground-muted text-xs">
          {expanded.extraBlocked
            ? gt`Show fewer requests`
            : gt`Show ${{ count: view.extraBlocked.length }} more requests`}
        </Text>
      </Pressable>
    );
  const shelf = view.shelves[kind];
  const label = {
    blocked: gt`Blocked`,
    now: gt`Lineup`,
    waiting: gt`Queue`,
    working: gt`Bench`,
  }[kind];
  // Benched work left the lineup on purpose, so only fresh queue entries can fill a slot.
  const canFill =
    kind === "now" &&
    view.roster.emptySlots > 0 &&
    view.shelves.waiting.rows.some((row) => !view.roster.benchedKeys.has(row.rosterKey));
  const header = (
    <ThreadShelfButton
      pane={pane}
      label={label}
      warning={kind === "blocked" && shelf.rows.length > 0}
      count={
        kind === "waiting" && shelf.status === "live" ? `(${shelf.rows.length})` : status(shelf)
      }
      expanded={expanded[kind]}
      onToggle={() => onToggle(kind)}
    />
  );
  const muted = pane === "sidebar" ? "text-drawer-foreground-muted" : "text-foreground-muted";
  return (
    <>
      {kind === "now" ? (
        // The slot count sits inside the stepper, so the lineup reads as one control: − 3/4 +.
        <View className={cn("flex-row items-center", pane === "sidebar" ? "pe-1" : "pe-3")}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ expanded: expanded.now }}
            className={cn(
              "min-h-[44px] min-w-0 flex-1 flex-row items-center gap-1.5 active:opacity-60",
              pane === "sidebar" ? "ps-3" : "ps-5",
            )}
            onPress={() => onToggle("now")}
          >
            <Text numberOfLines={1} className={cn("shrink text-xs font-t3-medium", muted)}>
              {label}
            </Text>
            <SymbolView
              name={expanded.now ? "chevron.down" : "chevron.right"}
              size={11}
              tintColorClassName={
                pane === "sidebar" ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
              }
            />
            {shelf.status === "live" ? null : (
              <Text numberOfLines={1} className={cn("shrink text-xs", muted)}>
                {status(shelf)}
              </Text>
            )}
          </Pressable>
          {canFill ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Fill empty slots from the queue`}
              className="min-h-[44px] items-center justify-center px-1 active:opacity-60"
              onPress={focus.lineup.fill}
            >
              <View className="rounded-full bg-primary/15 px-3 py-1">
                <Text className="text-xs font-t3-medium text-primary-text">{gt`Fill`}</Text>
              </View>
            </Pressable>
          ) : null}
          <RosterStepper
            size={view.roster.size}
            filled={view.roster.filled}
            onResize={(delta) => focus.lineup.resize(delta, view.roster)}
          />
        </View>
      ) : (
        header
      )}
      {shelf.status === "loading" ? (
        <View className="mx-4 my-3 h-3 w-3/5 rounded bg-secondary" />
      ) : null}
    </>
  );
}

interface MobileActions {
  onOpen: OpenThread;
  onSettle: (thread: EnvironmentThreadShell) => Promise<boolean>;
  onSnooze: (thread: EnvironmentThreadShell, until: string) => void;
  canOperate: (id: EnvironmentId) => boolean;
}

function MobileWatch({
  items,
  actions,
}: {
  items: readonly CustomerWatchItem[];
  actions: MobileActions;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const chat = useIncidentActions();
  const summary = customerWatchSummary(items);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const preference = AsyncResult.isSuccess(preferences)
    ? preferences.value.factoryWatch
    : undefined;
  const emergencies = items
    .filter((item) => item.tone === "red")
    .map((item) => item.incident.generation);
  // A collapsed card stays collapsed across tabs and launches, until an emergency it has not shown.
  const expanded = preference
    ? !preference.collapsed ||
      emergencies.some((generation) => !preference.acknowledged.includes(generation))
    : summary.hasEmergency || summary.diagnosing > 0;
  const toggle = () =>
    void save({
      transform: (current) => ({
        factoryWatch: {
          collapsed: expanded,
          acknowledged: [
            ...new Set([...(current.factoryWatch?.acknowledged ?? []), ...emergencies]),
          ].slice(-64),
        },
      }),
    });
  const now = new Date(useNowMinuteMs()).toISOString();
  const m = useMessages();
  const [details, setDetails] = useState<string | null>(null);
  const open = (item: CustomerWatchItem) => {
    const { incident, thread, stale, tone } = item;
    const environmentId = chat.environmentFor(item);
    const nodeId = incident.hotpatch?.wave2TodoId;
    if (tone === "green" && nodeId)
      navigation.navigate("TaskGraph", { environmentId, nodeId, explicit: true });
    else if (tone !== "green" && thread) actions.onOpen(thread);
    else if (tone === "green" || stale || !actions.canOperate(environmentId))
      setDetails(details === incident.generation ? null : incident.generation);
    else void chat.start(item, actions.onOpen);
  };
  return (
    <View
      className={cn(
        "mx-2 mb-1 pb-1",
        summary.hasEmergency
          ? "rounded-xl border border-danger-foreground/60 bg-danger shadow-md shadow-danger-foreground/35"
          : "border-b border-border",
      )}
    >
      <View className="flex-row items-start">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          className="min-h-[44px] min-w-0 flex-1 gap-1 rounded-lg px-2 py-1.5 active:bg-secondary"
          onPress={toggle}
        >
          <View className="flex-row items-center gap-1.5">
            <SymbolView
              name={expanded ? "chevron.down" : "chevron.right"}
              size={12}
              tintColorClassName="accent-foreground-muted"
            />
            <Text className="shrink text-sm font-t3-medium text-foreground">{gt`Customer Watch`}</Text>
            <Text className="flex-1 text-xs tabular-nums text-foreground-muted">
              {summary.total}
            </Text>
          </View>
          <View className="flex-row flex-wrap gap-1">
            {summary.emergency > 0 ? (
              <Text className="overflow-hidden rounded-full bg-danger-foreground/15 px-1.5 text-[11px] font-t3-medium tabular-nums text-danger-foreground">{gt`${{ count: summary.emergency }} emergency`}</Text>
            ) : null}
            {summary.diagnosing > 0 ? (
              <Text className="overflow-hidden rounded-full bg-warning px-1.5 text-[11px] font-t3-medium tabular-nums text-warning-foreground">{gt`${{ count: summary.diagnosing }} diagnosing`}</Text>
            ) : null}
            {summary.hotpatched > 0 ? (
              <Text className="overflow-hidden rounded-full bg-adaptive-emerald-700-300/15 px-1.5 text-[11px] font-t3-medium tabular-nums text-adaptive-emerald-700-300">{gt`${{ count: summary.hotpatched }} hotpatched`}</Text>
            ) : null}
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Customer Watch history`}
          className="size-[44px] items-center justify-center rounded-lg active:bg-secondary"
          onPress={() => navigation.navigate("CustomerWatch")}
        >
          <SymbolView
            name="arrow.up.right"
            size={16}
            tintColorClassName="accent-foreground-muted"
          />
        </Pressable>
      </View>
      {expanded &&
        items.map((item) => {
          const { incident, tone, stale } = item;
          const customer = incident.customerName ?? incident.title;
          const expiry = focusCountdown(incident.hotpatch?.expiresAt ?? null, now, m);
          return (
            <Pressable
              accessibilityRole="button"
              key={incident.generation}
              className="min-h-[44px] justify-center rounded-lg px-2 py-1 active:bg-secondary"
              onPress={() => open(item)}
            >
              {tone === "green" ? (
                <Text className="text-xs text-adaptive-emerald-700-300" numberOfLines={2}>
                  {expiry && !expiry.late
                    ? gt`${{ customer }} · Hotpatch active (expires ${{ duration: expiry.text }})`
                    : gt`${{ customer }} · Hotpatch active`}
                </Text>
              ) : (
                <>
                  <Text className="text-sm font-t3-medium text-foreground" numberOfLines={2}>
                    {incident.title}
                  </Text>
                  <View className="flex-row items-center">
                    <ConnectionStatusDot
                      state={tone === "red" ? "error" : "connecting"}
                      size={6}
                      pulse={tone === "amber"}
                    />
                    <Text
                      className={
                        tone === "red"
                          ? "text-xs text-danger-foreground"
                          : "text-xs text-warning-foreground"
                      }
                    >
                      {tone === "red" ? gt`Needs you` : gt`Diagnosing`}
                      {stale ? gt` · Last known` : null}
                    </Text>
                  </View>
                </>
              )}
              {details === incident.generation ? (
                <TaskMarkdown
                  text={incident.hotpatch?.summary || incident.impact || incident.whatBroke}
                />
              ) : null}
              {chat.failure?.generation === incident.generation ? (
                <Text
                  accessibilityLiveRegion="polite"
                  className="text-xs text-danger-foreground"
                >{gt`Couldn’t open incident chat`}</Text>
              ) : null}
            </Pressable>
          );
        })}
    </View>
  );
}

/** The lineup size control: one slot fewer, the slots in use, one slot more. */
export function RosterStepper({
  size,
  filled,
  onResize,
  className,
}: {
  size: number;
  /** Slots in use. With it the middle reads `3/4`; without, the size alone. */
  filled?: number;
  onResize: (delta: 1 | -1) => void;
  className?: string;
}) {
  const gt = useGT();
  const step = (delta: 1 | -1, label: string, disabled: boolean) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      className={cn(
        "size-[44px] items-center justify-center active:opacity-60",
        disabled && "opacity-35",
      )}
      onPress={() => onResize(delta)}
    >
      <View className="size-7 items-center justify-center rounded-full bg-secondary">
        <SymbolView
          name={delta === 1 ? "plus" : "minus"}
          size={12}
          tintColorClassName="accent-foreground"
        />
      </View>
    </Pressable>
  );
  return (
    <View
      accessibilityLabel={gt`Lineup size`}
      className={cn("shrink-0 flex-row items-center", className)}
    >
      {step(-1, gt`Remove a lineup slot`, size <= MIN_FACTORY_ROSTER_SIZE)}
      <Text
        accessibilityLabel={
          filled === undefined ? undefined : gt`${{ filled }} of ${{ size }} lineup slots filled`
        }
        className="min-w-[26px] text-center text-sm font-t3-medium text-foreground"
        style={{ fontVariant: ["tabular-nums"] }}
      >
        {filled === undefined ? size : `${filled}/${size}`}
      </Text>
      {step(1, gt`Add a lineup slot`, size >= MAX_FACTORY_ROSTER_SIZE)}
    </View>
  );
}

const briefAction =
  "min-h-[44px] min-w-[44px] items-center justify-center rounded-full px-3 py-1 active:opacity-70";

/** Ready personal tasks and goals above the Chats list. Start opens each as a normal chat. */
export function PersonalTasksShelf({
  item,
  focus,
  pane,
  ...actions
}: TaskActions & {
  item: PersonalTaskListItem;
  focus: ReturnType<typeof useThreadFocus>;
  pane: "screen" | "sidebar";
}) {
  const gt = useGT();
  if (item.kind === "task")
    return item.task ? <MobileTask row={item.task} pane={pane} actions={actions} /> : null;
  if (item.kind === "more")
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: item.hidden === 0 }}
        className={cn(
          "min-h-[44px] justify-center active:opacity-60",
          pane === "sidebar" ? "px-3" : "px-5",
        )}
        onPress={focus.toggleAllTasks}
      >
        <Text className="text-xs text-foreground-muted">
          {item.hidden === 0 ? gt`Show fewer tasks` : gt`Show ${{ count: item.hidden }} more tasks`}
        </Text>
      </Pressable>
    );
  return (
    <ThreadShelfButton
      pane={pane}
      label={gt`Tasks & Goals`}
      count={item.count}
      expanded={item.expanded}
      onToggle={focus.toggleTasks}
    />
  );
}

type TaskActions = Pick<MobileActions, "onOpen" | "canOperate">;

/** A ready task with no chat yet. The title opens it in the graph. Start creates its chat. */
function MobileTask({
  row,
  pane,
  actions,
  rosterAction,
  onRosterAction,
  onQueuePin,
}: {
  row: FocusTaskRow;
  pane: "screen" | "sidebar";
  actions: TaskActions;
  rosterAction?: "add" | "remove" | undefined;
  onRosterAction?: (key: string, action: "add" | "remove") => void;
  /** Set on a queued task: pins it to the top of the queue, or unpins it. */
  onQueuePin?: ((pin: QueuePin) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const command = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { environmentId, nodeId } = row;
  const name = row.landmark ?? row.title;
  const disabled = row.receded || !actions.canOperate(environmentId) || busy;
  const start = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFailure(null);
    const result = await command({
      environmentId,
      input: {
        environmentId,
        action: "start",
        nodeId,
        ...(typeof row.revision === "number" ? { expectedRevision: row.revision } : {}),
      },
    });
    pending.current = false;
    setBusy(false);
    if (result._tag === "Success") {
      const { threadId, draft } = result.value;
      if (!threadId) return;
      // As in the graph: never replace a prompt the user has begun.
      const key = scopedThreadKey({ environmentId, threadId });
      if (draft && isComposerDraftEmpty(getComposerDraftSnapshot(key)))
        setComposerDraftText(key, draft);
      actions.onOpen({ environmentId, threadId });
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setFailure(
        isFocusRequestError(error)
          ? error.message
          : gt`Couldn’t confirm the task update. Check the latest graph.`,
      );
    }
  };
  return (
    <View className={cn(pane === "sidebar" ? "ps-3 pe-1.5" : "ps-5 pe-3.5")}>
      <View className={cn("flex-row items-center gap-1", row.receded && "opacity-60")}>
        <Pressable
          accessibilityRole="button"
          accessibilityHint={gt`Task details`}
          className="min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2 active:opacity-60"
          onPress={() =>
            navigation.navigate("TaskGraph", { environmentId, nodeId, explicit: true })
          }
        >
          <SymbolView name="circle.dashed" size={14} tintColorClassName="accent-foreground-muted" />
          <Text numberOfLines={1} className="min-w-0 shrink text-sm font-t3-medium text-foreground">
            {name}
          </Text>
          {!row.inRoster && row.priority ? (
            <TaskPriorityPill tag={taskPriorityTag(row.priority, false)} />
          ) : null}
          {row.taskKind === "goal" ? (
            <Text
              numberOfLines={1}
              className="shrink-0 overflow-hidden rounded bg-subtle-strong px-1.5 py-px text-[11px] leading-[15px] font-t3-medium text-foreground-muted"
            >
              {gt({ context: "task kind badge" })`Goal`}
            </Text>
          ) : null}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityHint={name}
          accessibilityState={{ disabled, busy }}
          disabled={disabled}
          className="min-h-[44px] min-w-[44px] items-center justify-center px-1.5 active:opacity-70"
          onPress={() => void start()}
        >
          <View className={cn("rounded-full bg-secondary px-3.5 py-1.5", disabled && "opacity-50")}>
            <Text className="text-sm font-t3-medium text-foreground">
              {focusBadgeLabel("start", m)}
            </Text>
          </View>
        </Pressable>
        {onQueuePin && actions.canOperate(environmentId) ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={row.queuePinned ? gt`Unpin from queue` : gt`Pin to top of queue`}
            accessibilityHint={name}
            accessibilityState={{ selected: row.queuePinned === true }}
            className="min-h-[44px] w-9 items-center justify-center active:opacity-60"
            onPress={() =>
              onQueuePin({
                rosterKey: row.rosterKey,
                pinned: row.queuePinned === true,
                promoted: Boolean(row.queueTopAt),
                environmentId,
                revision: row.revision,
              })
            }
          >
            <SymbolView
              name="pin"
              size={14}
              tintColorClassName={row.queuePinned ? "accent-primary" : "accent-foreground-muted"}
            />
          </Pressable>
        ) : null}
        {rosterAction && onRosterAction ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={rosterAction === "add" ? gt`Add to lineup` : gt`Remove from lineup`}
            accessibilityHint={name}
            className="min-h-[44px] w-9 items-center justify-center active:opacity-60"
            onPress={() => onRosterAction(row.rosterKey, rosterAction)}
          >
            <SymbolView
              name={rosterAction === "add" ? "plus" : "xmark"}
              size={13}
              tintColorClassName="accent-foreground-muted"
            />
          </Pressable>
        ) : null}
      </View>
      {failure ? (
        <Text accessibilityLiveRegion="polite" className="pb-2 text-xs text-danger-foreground">
          {failure}
        </Text>
      ) : null}
    </View>
  );
}

function MobileBrief({
  row,
  actions,
  onUnlock,
}: {
  row: FocusThreadRow;
  actions: MobileActions;
  onUnlock?: ((key: string) => void) | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { overview, thread } = row;
  const safe = overview?.safeToClose ?? null;
  const readOnly = row.receded || !actions.canOperate(thread.environmentId);
  const outcome =
    workflowOneLine(overview?.verdict || overview?.whatChanged || overview?.goal || "") ||
    thread.title;
  const settle = readOnly ? null : (
    <Pressable
      accessibilityRole="button"
      className={cn(briefAction, "bg-primary", expanded ? "flex-1" : "max-w-[50%]")}
      onPress={() =>
        void actions.onSettle(thread).then((settled) => {
          if (settled) onUnlock?.(row.rosterKey);
        })
      }
    >
      <Text className="text-center text-sm font-t3-medium text-primary-foreground">
        {gt({ context: "button: approve the review and finish this Factory chat" })`Approve & done`}
      </Text>
    </Pressable>
  );
  return (
    <View className="mx-3 mb-2 rounded-2xl bg-secondary/60 px-1.5 py-1">
      <View className="flex-row items-center gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityHint={gt`Details`}
          accessibilityState={{ expanded }}
          className="min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2 rounded-xl py-1 pr-1 pl-1.5 active:bg-secondary"
          onPress={() => setExpanded(!expanded)}
        >
          <SymbolView
            name={expanded ? "chevron.up" : "chevron.down"}
            size={16}
            tintColorClassName="accent-foreground-muted"
          />
          <Text numberOfLines={expanded ? 1 : 2} className="min-w-0 flex-1 text-xs text-foreground">
            {safe === null ? null : (
              <Text
                className={cn(
                  "font-t3-medium",
                  safe ? "text-adaptive-emerald-700-300" : "text-warning-foreground",
                )}
              >
                {safe ? gt`Safe to close` : gt`Check risk`}
                {" · "}
              </Text>
            )}
            {expanded ? gt`Overview` : outcome}
          </Text>
        </Pressable>
        {expanded ? null : settle}
      </View>
      {expanded ? (
        <View className="gap-2 border-t border-border px-1.5 pt-2 pb-1">
          {/* The packet reads in decision order. The goal is context, so it closes the list. */}
          {[
            ...(overview?.verdict ? [[gt`Verdict`, overview.verdict, true] as const] : []),
            [gt`What changed`, overview?.whatChanged] as const,
            [gt`Verified`, overview?.verifiedStatus] as const,
            [gt`Sharpest risk`, overview?.sharpestRisk] as const,
            ...(overview?.decisionNeeded
              ? [[gt`Decision needed`, overview.decisionNeeded, true] as const]
              : []),
            [gt`Goal`, overview?.goal ?? thread.title] as const,
          ].map(([label, body, lead]) => (
            <View key={label}>
              <Text
                className={cn(
                  "text-xs font-t3-medium",
                  lead ? "text-foreground" : "text-foreground-muted",
                )}
              >
                {label}
              </Text>
              <TaskMarkdown text={body || gt`Not reported`} />
            </View>
          ))}
          <View className="flex-row items-center gap-2 pt-1">
            {settle}
            <Pressable
              accessibilityRole="button"
              className={cn(briefAction, "flex-1 bg-card")}
              onPress={() =>
                actions.onOpen({ environmentId: thread.environmentId, threadId: thread.id })
              }
            >
              <Text className="text-center text-sm font-t3-medium text-foreground">
                {gt`Open chat`}
              </Text>
            </Pressable>
            {!readOnly ? (
              <Pressable
                accessibilityRole="button"
                className={cn(briefAction, "flex-1 bg-card")}
                accessibilityLabel={gt`Snooze for one hour`}
                onPress={() =>
                  actions.onSnooze(thread, new Date(Date.now() + 3600000).toISOString())
                }
              >
                <Text className="text-center text-sm font-t3-medium text-foreground">
                  {gt`Snooze`}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}
