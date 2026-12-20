import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  defaultFocusExpansion,
  focusBadgeLabel,
  focusShelfStatus,
  rosterHasOpenSlot,
  supportsFocus,
  taskPriorityTag,
  type FocusLane,
  type FocusMode,
  type FocusTaskRow,
} from "@t3tools/client-runtime/state/focus";
import {
  customerWatchSummary,
  groupWatchByPhase,
  selectCustomerWatch,
  type CustomerWatchItem,
  type WatchHealth,
} from "@t3tools/client-runtime/state/war-room";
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
import { FocusBadgePill } from "./FocusBadgePill";
import { useSidebarRowThreadKey } from "./useSidebarRowThreadKey";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { useEnvironmentQuery } from "../../state/query";
import type { FactoryGraphNode } from "@t3tools/contracts";
import { Pressable, Text, TextInput, View } from "react-native";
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
import { factoryManagerRowAction } from "./factoryManager";
import { FactoryHud } from "./FactoryHud";
import { FactoryManagerSlot } from "./FactoryManagerSlot";
import { FactoryTaskSheet, TurnProgress } from "./FactoryTurns";
import { TaskRing } from "./ThreadRing";
import { nodeRun, type FactoryRun } from "./factoryRun";
import { useFactoryRun } from "./useFactoryRun";
import { useFactoryManager } from "./useFactoryManager";
import { useFactoryRoster } from "./useFactoryRoster";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { ConnectionStatusDot } from "../connection/ConnectionStatusDot";
import { openSettings } from "../settings/settings-navigation";
import { WarRoomCard, WarRoomGroupLabel, WarRoomHealthPill, WarRoomRow } from "./WarRoom";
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

/** Mitigated incidents can wait for days. The list shows a few, the War Room shows all. */
const MITIGATED_PREVIEW_COUNT = 3;
const noThreads = Atom.make<readonly never[]>([]);
/** The tab just tapped. Its saved preference lands a few async steps later; the list does not wait. */
const tappedFocusModeAtom = Atom.make<FocusMode | null>(null);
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
  const supported = supportsFocus(servers, environmentId);
  const available = supported && searchQuery.trim() === "";
  const tapped = useAtomValue(tappedFocusModeAtom);
  const setTapped = useAtomSet(tappedFocusModeAtom);
  const selected =
    tapped ??
    (AsyncResult.isSuccess(preferences) && preferences.value.threadListFocus === false
      ? "all"
      : "focus");
  const active = available && selected === "focus";
  const graphEnvironmentId = environmentId ?? preferred;
  // The Factory's data outlives its tab. Chats and a search keep the lineup's threads loaded and
  // its rows computed, so coming back draws the list at once instead of loading it again.
  useAtomMount(supported ? focusEnvironment.mountRows : focusEnvironment.inactive);
  useAtomMount(supported ? steadyFocusThreadShellsAtom : noThreads);
  // The Factory tab reads this query. Kept fresh here, it opens on data instead of a spinner.
  useAtomMount(
    supported && graphEnvironmentId
      ? focusEnvironment.graph({ environmentId: graphEnvironmentId })
      : focusEnvironment.inactive,
  );
  const allThreads = useAtomValue(active ? steadyFocusThreadShellsAtom : noThreads);
  const lineup = useFactoryRoster(graphEnvironmentId);
  const manager = useFactoryManager(graphEnvironmentId);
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
    environmentId: graphEnvironmentId,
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
    manager: {
      /** Changes with the slot, for lists that must redraw their rows' menus. */
      key: manager.setting ? scopedThreadKey(manager.setting) : null,
      /** What a row's menu offers for the slot. A search still offers it. */
      rowAction: (thread: EnvironmentThreadShell) =>
        factoryManagerRowAction({
          supported,
          thread,
          context: manager.context,
          managerThread: manager.setting,
        }),
      changeRow: (thread: EnvironmentThreadShell, action: "set" | "remove") =>
        action === "set"
          ? manager.setFactoryManager({ environmentId: thread.environmentId, threadId: thread.id })
          : manager.clearFactoryManager(),
    },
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
    // The Factory Manager's chat is listed in its slot instead.
    chats:
      available && selected === "all"
        ? { servers, tasksExpanded, allTasksShown, factoryManagerThread: manager.setting }
        : undefined,
    toggleTasks: () => setTasksExpanded((previous) => !previous),
    toggleAllTasks: () => setAllTasksShown((previous) => !previous),
    select: (value: FocusMode) => {
      setTapped(value);
      void save({ transform: () => ({ threadListFocus: value === "focus" }) });
    },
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
  if (!focus.available) return <FactoryHud />;
  return (
    <>
      <FactoryHud />
      <View
        className={cn("flex-row items-center gap-1 pb-1", compact ? "pr-1 pl-2.5" : "pr-2 pl-4")}
      >
        <SegmentedControl<FocusMode | "graph">
          className="min-w-0 flex-1"
          role="tab"
          size={compact ? "compact" : "default"}
          options={[
            { value: "focus", label: gt`Lineup` },
            { value: "all", label: gt`Chats` },
            { value: "graph", label: gt`Factory` },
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
          accessibilityLabel={gt`War Room`}
          className="size-[44px] items-center justify-center rounded-full active:bg-secondary"
          onPress={() => navigation.navigate("CustomerWatch")}
        >
          <SymbolView
            name={
              tone === "red" || tone === "amber" ? "exclamationmark.shield" : "checkmark.shield"
            }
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
    </>
  );
}

export function ThreadFocusShelf({
  item,
  focus,
  pane,
  selectedThreadKey,
  ...actions
}: MobileActions & {
  item: FocusListItem;
  focus: ReturnType<typeof useThreadFocus>;
  pane: "screen" | "sidebar";
  /** The row the list highlights, which a new-task draft clears. */
  selectedThreadKey: string | null;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const m = useMessages();
  const { kind, view, expanded } = item;
  const onToggle = focus.toggle;
  if (kind === "empty") {
    const { environmentId, explicit } = focus;
    return (
      <View className="items-center gap-1 px-6 py-5">
        <Text className="text-center text-sm text-foreground-muted">
          {gt`Your lineup is clear. Pick a task in Factory.`}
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
            <Text className="text-sm font-t3-medium text-primary-text">{gt`Open Factory`}</Text>
          </Pressable>
        ) : null}
      </View>
    );
  }
  if (kind === "manager")
    return (
      <FactoryManagerSlot
        environmentId={focus.environmentId}
        selectedThreadKey={selectedThreadKey}
        pane={pane}
        onOpen={actions.onOpen}
        canOperate={actions.canOperate}
      />
    );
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
  if (kind === "watch")
    return <MobileWatch items={view.watch} health={view.watchHealth} actions={actions} />;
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
        onQueuePin={
          item.task.inRoster || item.task.badgeKind === "needs_you"
            ? undefined
            : focus.toggleQueuePin
        }
      />
    ) : null;
  if (kind === "emptySlot") {
    const { environmentId, explicit } = focus;
    return (
      <View className={pane === "sidebar" ? "px-3" : "px-5"}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Empty slot. Pick a task in Factory`}
          disabled={!environmentId}
          className="my-1 min-h-[44px] flex-row items-center gap-2 rounded-xl border border-dashed border-border px-3 active:opacity-60"
          onPress={() => {
            if (environmentId) navigation.navigate("TaskGraph", { environmentId, explicit });
          }}
        >
          <SymbolView name="plus" size={14} tintColorClassName="accent-foreground-muted" />
          <Text className="min-w-0 flex-1 text-sm text-foreground-muted">{gt`Empty slot`}</Text>
          <Text className="text-xs text-foreground-muted">{gt`Pick in Factory`}</Text>
          <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
        </Pressable>
      </View>
    );
  }
  if (kind === "recent")
    return (
      <View>
        <ThreadShelfButton
          pane={pane}
          label={gt`Recently done`}
          accessibilityHint={
            item.recent?.expanded
              ? gt`Collapses the finished Factory chats.`
              : gt`Expands the finished Factory chats.`
          }
          count={
            view.settled.length || !item.recent?.older
              ? `(${view.settled.length}${item.recent?.older ? "+" : ""})`
              : null
          }
          expanded={item.recent?.expanded === true}
          onToggle={focus.toggleRecent}
        />
        {item.recent?.expanded && focus.environmentId ? (
          <DoneTasks
            key={focus.environmentId}
            environmentId={focus.environmentId}
            visible={view.settled.slice(0, item.recent.limit)}
          />
        ) : null}
      </View>
    );
  if (kind === "recentMore") {
    const hidden = view.settled.length - (item.recent?.limit ?? 0);
    const older = item.recent?.older;
    return (
      <Pressable
        accessibilityRole="button"
        className={cn(
          "min-h-[44px] justify-center active:opacity-60",
          pane === "sidebar" ? "px-3" : "px-5",
        )}
        disabled={older?.loading}
        onPress={() => {
          older?.load();
          if (!older?.failed) focus.showMoreRecent();
        }}
      >
        <Text className="text-xs text-foreground-muted">
          {older?.loading
            ? gt({ context: "older threads are loading" })`Loading`
            : older?.failed
              ? gt`Could not load older threads. Retry`
              : older
                ? gt`Show more`
                : gt`Show ${{ count: Math.min(hidden, FACTORY_RECENT_PAGE_COUNT) }} more`}
        </Text>
      </Pressable>
    );
  }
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
  const canFill =
    kind === "now" && view.roster.emptySlots > 0 && view.shelves.waiting.rows.length > 0;
  const header = (
    <ThreadShelfButton
      pane={pane}
      label={label}
      warning={kind === "blocked" && shelf.rows.length > 0}
      count={focusShelfStatus(view, kind, m)}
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
                {focusShelfStatus(view, kind, m)}
              </Text>
            )}
          </Pressable>
          {canFill ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Fill empty slots from the queue`}
              className="min-h-[44px] items-center justify-center px-1 active:opacity-60"
              onPress={() => focus.lineup.fill(view.shelves.waiting.rows)}
            >
              <View className="rounded-full bg-primary/15 px-3 py-1">
                <Text className="text-xs font-t3-medium text-primary-text">{gt`Fill`}</Text>
              </View>
            </Pressable>
          ) : null}
          <RosterStepper
            size={view.roster.size}
            filled={view.roster.filled}
            onResize={focus.lineup.resize}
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
  canOperate: (id: EnvironmentId) => boolean;
}

function MobileWatch({
  items,
  health,
  actions,
}: {
  items: readonly CustomerWatchItem[];
  health: WatchHealth | null;
  actions: MobileActions;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const summary = customerWatchSummary(items);
  const groups = groupWatchByPhase(items);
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
    : summary.hasEmergency || summary.activeFire > 0;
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
  const hiddenMitigated = Math.max(0, groups.mitigated.length - MITIGATED_PREVIEW_COUNT);
  return (
    <View
      className={cn(
        // Urgency belongs to the card that needs a decision, never to the whole section.
        "mx-2 mb-1 border-b border-border pb-1",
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
            <Text className="flex-1 text-sm font-t3-medium text-foreground">{gt`War Room`}</Text>
          </View>
          {/* The groups below carry the counts while the section is open. */}
          <View className={expanded ? "hidden" : "flex-row flex-wrap gap-1"}>
            {summary.needsDecision > 0 ? (
              <Text className="overflow-hidden rounded-full bg-danger-foreground px-1.5 text-[11px] font-t3-bold tabular-nums text-screen">{gt`${{ count: summary.needsDecision }} needs decision`}</Text>
            ) : null}
            {summary.activeFire > 0 ? (
              <Text className="overflow-hidden rounded-full bg-danger-foreground/15 px-1.5 text-[11px] font-t3-medium tabular-nums text-danger-foreground">{gt`${{ count: summary.activeFire }} active fire`}</Text>
            ) : null}
            {summary.onGuard > 0 ? (
              <Text className="overflow-hidden rounded-full bg-adaptive-sky-500-a25-400-a25 px-1.5 text-[11px] font-t3-medium tabular-nums text-adaptive-sky-600-400">{gt`${{ count: summary.onGuard }} on guard`}</Text>
            ) : null}
            {summary.mitigated > 0 ? (
              <Text className="overflow-hidden rounded-full bg-adaptive-emerald-700-300/15 px-1.5 text-[11px] font-t3-medium tabular-nums text-adaptive-emerald-700-300">{gt`${{ count: summary.mitigated }} mitigated`}</Text>
            ) : null}
          </View>
          {health ? <WarRoomHealthPill health={health} /> : null}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open the War Room`}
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
      {expanded
        ? (["active_fire", "on_guard", "mitigated"] as const).map((phase) => {
            const group = groups[phase];
            if (!group.length) return null;
            const listed = phase === "mitigated" ? group.slice(0, MITIGATED_PREVIEW_COUNT) : group;
            return (
              <View key={phase} className="mt-1 gap-1 px-1">
                <View className="px-1">
                  <WarRoomGroupLabel phase={phase} count={group.length} />
                </View>
                {listed.map((item) =>
                  // A fire or a pending decision gets the whole card. The rest stay one row.
                  phase === "active_fire" || item.tone === "red" ? (
                    <WarRoomCard
                      key={item.incident.generation}
                      item={item}
                      now={now}
                      onOpen={actions.onOpen}
                    />
                  ) : (
                    <WarRoomRow key={item.incident.generation} item={item} now={now} />
                  ),
                )}
                {phase === "mitigated" && hiddenMitigated > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    className="min-h-[44px] justify-center px-2 active:opacity-70"
                    onPress={() => navigation.navigate("CustomerWatch")}
                  >
                    <Text className="text-xs text-foreground-muted">{gt`${{ count: hiddenMitigated }} more in the War Room`}</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })
        : null}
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

type TaskActions = MobileActions;

/** A task without a thread can still hold a lineup slot. */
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
  const isFactory = row.domain === "factory";
  const run = useFactoryRun(isFactory ? nodeId : null);
  const [showDetails, setShowDetails] = useState(false);
  const task: FactoryRun | null = isFactory
    ? (run?.task ?? {
        id: nodeId,
        title: row.title,
        brief: row.starterPrompt ?? null,
        ...(row.badgeKind === "needs_you"
          ? { state: "waiting_human" }
          : row.runnable === false
            ? {}
            : { state: "ready" }),
      })
    : null;
  const canStart =
    !task || (row.runnable !== false && (task.state === "ready" || task.state === "unstarted"));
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
      const { environmentId, threadId, draft } = result.value;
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
          : gt`Couldn’t confirm the task update. Check Factory.`,
      );
    }
  };
  return (
    <View className={cn(pane === "sidebar" ? "ps-3 pe-1.5" : "ps-5 pe-3.5")}>
      {task ? <TaskRing task={task} environmentId={environmentId} /> : null}
      <View className={cn("flex-row items-center gap-1", row.receded && "opacity-60")}>
        <Pressable
          accessibilityRole="button"
          accessibilityHint={gt`Task details`}
          className="min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2 active:opacity-60"
          onPress={() => {
            if (task) setShowDetails(true);
            else navigation.navigate("TaskGraph", { environmentId, nodeId, explicit: true });
          }}
        >
          <SymbolView name="circle.dashed" size={14} tintColorClassName="accent-foreground-muted" />
          <View className="min-w-0 shrink gap-1 py-1">
            <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
              {name}
            </Text>
            {task ? <TurnProgress task={task} /> : null}
          </View>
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
        {!canStart ? null : row.badgeKind === "needs_you" ? (
          <FocusBadgePill kind={row.badgeKind} inLineup={row.inRoster} />
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityHint={name}
            accessibilityState={{ disabled, busy }}
            disabled={disabled}
            className="min-h-[44px] min-w-[44px] items-center justify-center px-1.5 active:opacity-70"
            onPress={() => void start()}
          >
            <View
              className={cn("rounded-full bg-secondary px-3.5 py-1.5", disabled && "opacity-50")}
            >
              <Text className="text-sm font-t3-medium text-foreground">
                {focusBadgeLabel("start", m)}
              </Text>
            </View>
          </Pressable>
        )}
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
      {task && showDetails ? (
        <FactoryTaskSheet
          task={task}
          environmentId={run?.environmentId ?? environmentId}
          onClose={() => setShowDetails(false)}
          onOpen={actions.onOpen}
        />
      ) : null}
      {failure ? (
        <Text accessibilityLiveRegion="polite" className="pb-2 text-xs text-danger-foreground">
          {failure}
        </Text>
      ) : null}
    </View>
  );
}

function DoneTasks({
  environmentId,
  visible,
}: {
  environmentId: EnvironmentId;
  visible: readonly EnvironmentThreadShell[];
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const [text, setText] = useState("");
  const [{ q, cursor, previous }, setPage] = useState<{
    q: string;
    cursor: string | null;
    previous: readonly FactoryGraphNode[];
  }>({ q: "", cursor: null, previous: [] });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounce the history request while typing.
  useEffect(() => {
    if (q === text.trim()) return;
    const timer = setTimeout(() => setPage({ q: text.trim(), cursor: null, previous: [] }), 200);
    return () => clearTimeout(timer);
  }, [text, q]);
  const page = useEnvironmentQuery(
    focusEnvironment.searchTasks({
      environmentId,
      input: {
        environmentId,
        status: "done",
        domain: "factory",
        limit: 20,
        q,
        ...(cursor ? { cursor } : {}),
      },
    }),
  );
  const items = [...previous, ...(page.data?.items ?? [])];
  const next = page.data?.nextCursor;
  return (
    <View className="px-3">
      <TextInput
        value={text}
        onChangeText={setText}
        placeholder={gt`Search completed tasks`}
        accessibilityLabel={gt`Search completed tasks`}
        className="min-h-[44px] rounded-lg bg-secondary px-3 text-sm text-foreground"
      />
      {items
        .filter(
          (node) =>
            q ||
            !visible.some(
              (thread) =>
                thread.id === node.threadId &&
                thread.environmentId === (node.environmentId ?? environmentId),
            ),
        )
        .map((node) => {
          const task = nodeRun(node);
          return (
            <Pressable
              key={node.id}
              accessibilityRole="button"
              className="min-h-[44px] justify-center px-2 active:bg-secondary"
              onPress={() =>
                navigation.navigate("TaskGraph", { environmentId, nodeId: node.id, explicit: true })
              }
            >
              <Text numberOfLines={1} className="text-sm text-foreground">
                {node.landmark || node.title}
              </Text>
              {task ? <TurnProgress task={task} /> : null}
              {node.threadTitle && node.threadTitle !== node.title && (
                <Text numberOfLines={1} className="text-xs text-foreground-muted">
                  {node.threadTitle}
                </Text>
              )}
            </Pressable>
          );
        })}
      {page.error || (next && next !== cursor) ? (
        <Pressable
          accessibilityRole="button"
          className="min-h-[44px] justify-center"
          onPress={() =>
            page.error ? page.refresh() : setPage({ q, cursor: next ?? null, previous: items })
          }
        >
          <Text className="text-xs text-foreground-muted">
            {page.error ? gt`Retry` : gt`Show more tasks`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
