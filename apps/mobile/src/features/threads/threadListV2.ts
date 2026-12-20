import {
  adjacentGroupMembers,
  threadGroupRows,
  groupRowsEqual,
  type ThreadGroupRow,
} from "@t3tools/client-runtime/state/thread-groups";
import { msg, plural, part as gtPart } from "gt-react-native";
import {
  canSnooze,
  effectiveSnoozed,
  hasQueuedTurnStart,
  pickSnoozePreset,
  QUEUED_TURN_START_GRACE_MS,
  resolveSnoozePresets,
  snoozeWakeLabel,
  threadWokeAt,
  type SnoozePreset,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  focusCountdown,
  focusRowKey,
  focusRowLabel,
  focusWaitingReason,
  isFocusThreadRow,
  PERSONAL_TASK_PREVIEW_COUNT,
  rosterHasOpenSlot,
  selectFocus,
  taskPriorityTag,
  visibleFocusRows,
  type FocusBadgeKind,
  type FocusExpansion,
  type FocusLane,
  type LineupAttentionState,
  type FocusServer,
  type FocusTaskRow,
  type FocusThreadRow,
  type FocusView,
  type TaskPriorityTag,
} from "@t3tools/client-runtime/state/focus";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { resolveThreadProviderStack } from "@t3tools/client-runtime/state/models";
import {
  filterSearchableThreads,
  threadSearchMatchKey,
} from "@t3tools/client-runtime/state/thread-search";
import { foldSearchQuery } from "@t3tools/shared/paletteSearch";
import { createInboxReturnTracker } from "@t3tools/client-runtime/state/thread-inbox";
import {
  buildProjectFolderSections,
  createMemoizedSettledThreadSorter,
  deriveThreadListShelves,
  filterVisibleThreadListThreads,
  layoutThreadListV2RowMenuActions,
  partitionThreadList,
  projectFolderListItemsAreEqual,
  resolveThreadListSection,
  searchThreadList,
  spliceProjectFolderListItems,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
  type ThreadListV2ProjectFolder,
  type ThreadListV2ProjectFolderListItem,
  type ThreadListV2ProjectFolderMoreListItem,
  type ThreadListV2ProjectFolders,
  type ThreadListV2Variant,
} from "@t3tools/client-runtime/state/thread-list";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  sortActiveThreadsByOrderKey,
  resolveSettledThreadTimestamp,
  resolveThreadActivityTimestamp,
  sortPinnedThreadsByOrderKey,
} from "@t3tools/client-runtime/state/thread-sort";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { FactoryRosterSettings, SnoozePresetSetting } from "@t3tools/contracts/settings";

import type { ThreadListProvider } from "../../state/thread-list-environments";
import type { ThreadMoveAvailability } from "./threadOrder";

import { relativeTime } from "../../lib/time";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { m, type MessageResolver } from "../../i18n/messages";

import {
  applyPendingThreadOrder,
  reconcilePendingThreadOrder,
  type PendingThreadOrder,
} from "./threadOrder";

export const threadListInboxReturns = createInboxReturnTracker();

export function resolveThreadListV2ProviderStack(
  thread: Pick<EnvironmentThreadShell, "providerInstanceHistory" | "modelSelection" | "runtime">,
  providers: ReadonlyArray<ThreadListProvider> | undefined,
): ReadonlyArray<ThreadListProvider> {
  if (providers === undefined) return [];
  const stack = resolveThreadProviderStack(thread).flatMap((instanceId) => {
    const provider = providers.find((candidate) => candidate.instanceId === instanceId);
    return provider === undefined ? [] : [provider];
  });
  const currentInstanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  return stack.at(-1)?.instanceId === currentInstanceId ? stack : [];
}

export type ThreadListV2Status = ThreadListStatus;
export type ThreadListV2SwipeAction = "archive" | "settle" | "unsettle" | "snooze" | "unsnooze";

/**
 * Presets for a row's snooze menu, read at the list's minute instead of the
 * clock: the compiler keys a row's memo on its inputs, so a clock read inside
 * it would keep the times from the row's first render.
 */
export function resolveThreadListV2SnoozePresets(
  input: {
    readonly secondary: "snooze" | null;
    readonly now: string;
    readonly presets: ReadonlyArray<SnoozePresetSetting> | undefined;
  },
  resolve: MessageResolver = m,
): ReadonlyArray<SnoozePreset> {
  return input.secondary === "snooze"
    ? resolveSnoozePresets(new Date(input.now), presetOptions(input.presets), resolve)
    : [];
}

export function resolveThreadListV2SnoozePresetsByEnvironment(
  presetsByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<SnoozePresetSetting> | undefined>,
  now: string,
  resolve: MessageResolver,
  // Keep the memo keyed to the catalog even if its resolver retains its identity.
  _locale: string,
): ReadonlyMap<EnvironmentId, ReadonlyArray<SnoozePreset>> {
  const bySettings = new Map<
    ReadonlyArray<SnoozePresetSetting> | undefined,
    ReadonlyArray<SnoozePreset>
  >();
  const date = new Date(now);
  return new Map(
    Array.from(presetsByEnvironment, ([environmentId, settings]) => {
      let presets = bySettings.get(settings);
      if (!presets) {
        presets = resolveSnoozePresets(date, presetOptions(settings), resolve);
        bySettings.set(settings, presets);
      }
      return [environmentId, presets];
    }),
  );
}

function presetOptions(presets: ReadonlyArray<SnoozePresetSetting> | undefined) {
  return presets ? { presets } : {};
}

export function resolveThreadListV2SnoozeMenuSelection(input: {
  readonly event: string;
  readonly displayedPresets: ReadonlyArray<SnoozePreset>;
  readonly now: Date;
  readonly presets: ReadonlyArray<SnoozePresetSetting> | undefined;
}):
  | { readonly _tag: "selected"; readonly preset: SnoozePreset }
  | { readonly _tag: "expired" }
  | { readonly _tag: "not-snooze" } {
  if (!input.event.startsWith("snooze:")) return { _tag: "not-snooze" };
  const preset = pickSnoozePreset({
    shown: input.displayedPresets,
    id: input.event.slice("snooze:".length),
    now: input.now,
    ...presetOptions(input.presets),
    resolve: m,
  });
  return preset ? { _tag: "selected", preset } : { _tag: "expired" };
}

export function resolveThreadListV2SwipeActions(input: {
  readonly variant: ThreadListV2Variant;
  readonly settlementSupported: boolean;
  readonly snoozeSupported: boolean;
  readonly snoozable: boolean;
  readonly snoozed?: boolean;
}): {
  readonly primary: Exclude<ThreadListV2SwipeAction, "snooze">;
  readonly secondary: "snooze" | null;
} {
  if (input.snoozed === true) {
    return { primary: "unsnooze", secondary: null };
  }
  const primary = input.settlementSupported
    ? input.variant === "slim"
      ? "unsettle"
      : "settle"
    : "archive";
  return {
    primary,
    secondary: input.snoozeSupported && input.snoozable ? "snooze" : null,
  };
}

export { layoutThreadListV2RowMenuActions };

export function resolveThreadListV2SnoozeGateExpiryMs(
  thread: Pick<
    EnvironmentThreadShell,
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "pendingSubagentRequest"
    | "latestRun"
    | "latestUserMessageAt"
    | "runtime"
  >,
  options: { readonly now: string },
): number | null {
  if (thread.hasPendingApprovals) return null;
  if (thread.pendingSubagentRequest != null) return null;
  if (!hasQueuedTurnStart(thread, options)) return null;
  const messageAtMs = Date.parse(thread.latestUserMessageAt ?? "");
  if (Number.isNaN(messageAtMs)) return null;
  return messageAtMs + QUEUED_TURN_START_GRACE_MS;
}

/** The earliest `snoozedUntil` strictly after `nowMs`, in epoch ms. */
export function nextSnoozeWakeAfter(
  threads: ReadonlyArray<{ readonly snoozedUntil?: string | null }>,
  nowMs: number,
): number | null {
  let next: number | null = null;
  for (const thread of threads) {
    if (thread.snoozedUntil == null) continue;
    const wakeAtMs = Date.parse(thread.snoozedUntil);
    if (wakeAtMs > nowMs && (next === null || wakeAtMs < next)) next = wakeAtMs;
  }
  return next;
}

// Outside search, the clock only changes list membership/order at snooze deadlines.
export function threadListV2LayoutTime(input: {
  readonly threads: ReadonlyArray<{ readonly snoozedUntil?: string | null }>;
  readonly now: string;
  readonly searchQuery: string;
}) {
  if (input.searchQuery !== "") return input.now;
  const nowMs = Date.parse(input.now);
  if (!Number.isFinite(nowMs)) return input.now;
  let previousWakeAt: number | undefined;
  let nextWakeAt: number | undefined;
  for (const thread of input.threads) {
    if (thread.snoozedUntil == null) continue;
    const wakeAt = Date.parse(thread.snoozedUntil);
    if (!Number.isFinite(wakeAt)) continue;
    if (wakeAt <= nowMs) previousWakeAt = Math.max(previousWakeAt ?? wakeAt, wakeAt);
    else nextWakeAt = Math.min(nextWakeAt ?? wakeAt, wakeAt);
  }
  return new Date(previousWakeAt ?? (nextWakeAt === undefined ? 0 : nextWakeAt - 1)).toISOString();
}

export const THREAD_LIST_V2_SETTLED_INITIAL_COUNT = THREAD_LIST_SETTLED_INITIAL_COUNT;
export const THREAD_LIST_V2_SETTLED_PAGE_COUNT = THREAD_LIST_SETTLED_PAGE_COUNT;

export { hasUnseenCompletion as threadHasUnseenCompletion };

export function resolveThreadListV2WokeAt(
  thread: EnvironmentThreadShell,
  options: { readonly now: string },
): string | null {
  // Older servers cannot persist an acknowledgement.
  if (thread.lastVisitedAt === undefined || thread.settledOverride === "settled") return null;
  const wokeAt = threadWokeAt(thread, options);
  const wokeAtMs = Date.parse(wokeAt ?? "");
  const lastVisitedAtMs = Date.parse(thread.lastVisitedAt ?? "");
  return !Number.isNaN(wokeAtMs) && (Number.isNaN(lastVisitedAtMs) || lastVisitedAtMs < wokeAtMs)
    ? wokeAt
    : null;
}

export const resolveThreadListV2Status = resolveThreadListStatus;

export function threadListV2ShowMoreAccessibilityLabel(
  hiddenCount: number,
  resolve: MessageResolver = m,
): string {
  return resolve(
    msg`${plural(
      { count: Math.min(hiddenCount, THREAD_LIST_V2_SETTLED_PAGE_COUNT) },
      {
        one: gtPart`Show ${{ count: Math.min(hiddenCount, THREAD_LIST_V2_SETTLED_PAGE_COUNT) }} more settled thread`,
        other: gtPart`Show ${{ count: Math.min(hiddenCount, THREAD_LIST_V2_SETTLED_PAGE_COUNT) }} more settled threads`,
      },
    )}`,
  );
}

export function threadListV2RowAccessibilityLabel(
  input: {
    readonly title: string;
    readonly variant: ThreadListV2Variant;
    readonly woke: boolean;
    readonly statusLabel: string | undefined;
    readonly timeLabel: string;
    readonly snoozeWakeLabel: string | undefined;
    readonly providerNameLabel: string | null;
    readonly hasQueuedMessages: boolean;
    readonly regeneratingTitle: boolean;
  },
  resolve: MessageResolver = m,
): string {
  // Mirrors the row's meta line: a card shows Woke, else its status, else the time.
  const meta =
    input.variant === "slim"
      ? (input.snoozeWakeLabel ?? input.timeLabel)
      : input.woke
        ? resolve(msg({ context: "thread came back from snooze" })`Woke`)
        : (input.statusLabel ?? input.timeLabel);
  // Leaves out empty parts, such as a ready row's time label while its Done is hidden.
  return [
    input.title,
    meta,
    input.providerNameLabel,
    input.hasQueuedMessages ? resolve(msg("messages queued to send")) : null,
    input.regeneratingTitle ? resolve(msg("regenerating title")) : null,
  ]
    .filter(Boolean)
    .join(", ");
}

export const resolveThreadListV2RowStatus = resolveThreadListRowStatus;

export function getThreadListV2OrderedSection(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly section: "pinned" | "active";
  readonly pendingOrder?: PendingThreadOrder | null;
  readonly now: string;
  readonly delegatedUnderParent?: ReadonlySet<string>;
  readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly queuedThreadKeys?: ReadonlySet<string>;
}): EnvironmentThreadShell[] {
  const queuedThreadKeys = input.queuedThreadKeys?.size ? input.queuedThreadKeys : undefined;
  const visible = filterVisibleThreadListThreads(input.threads, {
    delegatedUnderParent: input.delegatedUnderParent,
  });
  const threads = visible.filter((thread) => {
    const snoozed =
      (input.snoozeEnvironmentIds?.has(thread.environmentId) ?? true) &&
      effectiveSnoozed(thread, { now: input.now });
    const settled =
      (input.settlementEnvironmentIds?.has(thread.environmentId) ?? true) &&
      thread.settledOverride === "settled" &&
      queuedThreadKeys?.has(`${thread.environmentId}:${thread.id}`) !== true;
    return (
      resolveThreadListSection({ snoozed, settled, pinned: thread.pinnedAt != null }) ===
      input.section
    );
  });
  const ordered =
    input.section === "pinned"
      ? sortPinnedThreadsByOrderKey(threads)
      : sortActiveThreadsByOrderKey(threads, undefined, visible);
  const pending =
    input.pendingOrder?.section === input.section
      ? reconcilePendingThreadOrder(input.pendingOrder, ordered)
      : null;
  // Moves plan against the visible order, which keeps group members together.
  return [
    ...adjacentGroupMembers(
      applyPendingThreadOrder(ordered, input.section, pending),
      input.section !== "pinned",
    ),
  ];
}

export interface ThreadListV2Item {
  readonly receded?: boolean;
  /** The thread waits on something outside it, so a finished turn is not Done. */
  readonly focusWaiting?: boolean;
  /** The linked task's priority, shown on Focus rows. */
  readonly taskPriority?: TaskPriorityTag | undefined;
  /** What a thread in Now asks of you: a review or a plan. */
  readonly focusBadgeKind?: FocusBadgeKind | undefined;
  readonly lineupState?: LineupAttentionState | undefined;
  /** The one-tap lineup control a Factory row offers, with the roster key it acts on. */
  readonly rosterKey?: string | undefined;
  readonly rosterAction?: FactoryRosterAction | undefined;
  /** A Factory row: it trades the Chats list's pin, priority and settle for lineup controls. */
  readonly factory?: FactoryRowState | undefined;
  /** What a Factory row adds under its lines, inside its own card. */
  readonly focusFooter?: ThreadListV2FocusFooter | undefined;
  readonly countdown?: string | null;
  readonly outline?: ThreadGroupRow | undefined;
  readonly thread: EnvironmentThreadShell;
  readonly variant: ThreadListV2Variant;
  readonly snoozed: boolean;
  readonly pinned: boolean;
  readonly highPriority?: boolean;
  readonly wokeAt: string | null;
  readonly isLast: boolean;
}

/**
 * A review's overview, or the reason a chat waits. A reason is too long for a row's time slot.
 * It is part of the row, so the card that asks for a decision is the card that holds it.
 */
export interface ThreadListV2FocusFooter {
  readonly kind: "brief" | "waitingOn";
  readonly row: FocusThreadRow;
}

/** Rows are rebuilt on every clock tick, so compare what the footer shows, not the row object. */
function focusFootersEqual(
  a: ThreadListV2FocusFooter | undefined,
  b: ThreadListV2FocusFooter | undefined,
) {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.kind === b.kind &&
      a.row.overview === b.row.overview &&
      a.row.waitingOn === b.row.waitingOn)
  );
}

/** Join or leave the lineup, or release a finished member to Recently done. */
export type FactoryRosterAction = "add" | "remove" | "unlock";

export interface FactoryRowState {
  readonly shelf: "lineup" | "blocked" | "queue" | "recent";
  /** The linked task is finished. In the lineup the row waits to be unlocked. */
  readonly taskDone: boolean;
  /** The user locked this member in, so finishing its chat has to release the slot too. */
  readonly locked: boolean;
  /** Pinned to the top of the queue, by hand or by a Check-In promotion. */
  readonly queuePinned: boolean;
  /** The pin comes from Check-In, so unpinning clears it there as well. */
  readonly queuePromoted: boolean;
}

function factoryRowStatesEqual(a: FactoryRowState | undefined, b: FactoryRowState | undefined) {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.shelf === b.shelf &&
      a.taskDone === b.taskDone &&
      a.locked === b.locked &&
      a.queuePinned === b.queuePinned &&
      a.queuePromoted === b.queuePromoted)
  );
}

/** The Recently done shelf: closed until asked for, then a first page of finished chats. */
export interface FactoryRecentShelf {
  readonly expanded: boolean;
  readonly limit: number;
  readonly older?: {
    readonly loading: boolean;
    readonly failed: boolean;
    readonly load: () => void;
  };
}
export const FACTORY_RECENT_PAGE_COUNT = 8;

export interface ThreadListV2Layout {
  readonly focus?:
    | { view: FocusView; expanded: FocusExpansion; recent?: FactoryRecentShelf | undefined }
    | undefined;
  readonly items: ThreadListV2Item[];
  readonly projectFolders?: ReadonlyArray<ThreadListV2ProjectFolder> | null;
  readonly hiddenSettledCount: number;
  /** The settled rows the shelf may list, before its visible limit. */
  readonly listedSettledThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly workingCount: number;
  readonly workingShelfHeaderIndex: number | null;
  readonly snoozedCount: number;
  readonly snoozedShelfHeaderIndex: number | null;
  readonly settledCount: number;
  readonly settledShelfHeaderIndex: number | null;
  /** Arm a timeout here to repartition at snooze expiry rather than the next minute tick. */
  readonly nextSnoozeWakeAt: string | null;
  /** Threads listed only because their messages match the search. */
  readonly contentOnlyThreadKeys: ReadonlySet<string>;
}

export interface ThreadListV2ThreadListItem {
  readonly type: "v2-thread";
  readonly key: string;
  readonly item: ThreadListV2Item;
  readonly snoozeWakeLabelText: string | undefined;
  readonly timeLabel: string;
  readonly snoozePresetMinute: string | undefined;
  readonly showTrailingDivider: boolean;
  /** Include queued state in item equality; outbox writes do not update thread shells. */
  readonly hasQueuedMessages: boolean;
  readonly reorderSupported: boolean;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
}

export interface ThreadListV2PendingListItem {
  readonly type: "v2-pending";
  readonly key: string;
  readonly pendingTask: PendingNewTask;
  readonly showPendingDivider: boolean;
  readonly showTrailingDivider: boolean;
}

export interface ThreadListV2WorkingShelfListItem {
  readonly type: "v2-working-shelf";
  readonly key: "v2-working-shelf";
  readonly count: number;
  readonly expanded: boolean;
  readonly disabled: boolean;
}

export interface ThreadListV2SnoozedShelfListItem {
  readonly type: "v2-snoozed-shelf";
  readonly key: "v2-snoozed-shelf";
  readonly count: number;
  readonly expanded: boolean;
  /** Include disabled state in item equality; recycled cells ignore render-closure updates. */
  readonly disabled: boolean;
}

export interface ThreadListV2SettledShelfListItem {
  readonly type: "v2-settled-shelf";
  readonly key: "v2-settled-shelf";
  readonly count: number;
  readonly expanded: boolean;
  readonly disabled: boolean;
}

export interface FocusListItem {
  readonly type: "v2-focus";
  readonly key: string;
  readonly kind:
    | FocusLane
    | "manager"
    | "empty"
    | "actions"
    | "watch"
    | "extraBlocked"
    | "emptySlot"
    | "task"
    | "recent"
    | "recentMore";
  /** A ready task with no chat yet, listed among the threads of its shelf. */
  readonly task?: FocusTaskRow;
  readonly view: FocusView;
  readonly expanded: FocusExpansion;
  readonly recent?: FactoryRecentShelf | undefined;
}

/** The Chats list's ready personal tasks and goals: a header, its rows, and a "Show more" row. */
export interface PersonalTaskListItem {
  readonly type: "v2-personal";
  readonly key: string;
  readonly kind: "header" | "task" | "more";
  readonly count: number;
  /** Rows the preview leaves out; zero once every task shows. */
  readonly hidden: number;
  readonly expanded: boolean;
  readonly task?: FocusTaskRow;
}

export interface PersonalTaskSection {
  readonly tasks: readonly FocusTaskRow[];
  readonly expanded: boolean;
  readonly allShown: boolean;
}

export type ThreadListV2ListItem =
  | FocusListItem
  | PersonalTaskListItem
  | ThreadListV2ThreadListItem
  | ThreadListV2PendingListItem
  | ThreadListV2ProjectFolderListItem
  | ThreadListV2ProjectFolderMoreListItem
  | ThreadListV2WorkingShelfListItem
  | ThreadListV2SnoozedShelfListItem
  | ThreadListV2SettledShelfListItem;

export function isThreadListV2ListItem(value: {
  readonly type: string;
}): value is ThreadListV2ListItem {
  return (
    value.type === "v2-focus" ||
    value.type === "v2-personal" ||
    value.type === "v2-thread" ||
    value.type === "v2-pending" ||
    value.type === "v2-project-folder" ||
    value.type === "v2-project-folder-more" ||
    value.type === "v2-working-shelf" ||
    value.type === "v2-snoozed-shelf" ||
    value.type === "v2-settled-shelf"
  );
}

/** Compare rebuilt items by content so minute ticks and partition runs do not re-render every mounted row. */
export function threadListV2ListItemsAreEqual(
  previous: ThreadListV2ListItem,
  item: ThreadListV2ListItem,
): boolean {
  switch (item.type) {
    case "v2-focus":
      return (
        previous.type === "v2-focus" &&
        previous.key === item.key &&
        previous.view === item.view &&
        previous.expanded === item.expanded &&
        previous.recent === item.recent
      );
    case "v2-personal":
      return (
        previous.type === "v2-personal" &&
        previous.key === item.key &&
        previous.count === item.count &&
        previous.hidden === item.hidden &&
        previous.expanded === item.expanded &&
        previous.task === item.task
      );
    case "v2-thread":
      return (
        previous.type === "v2-thread" &&
        previous.key === item.key &&
        previous.item.thread === item.item.thread &&
        previous.item.receded === item.item.receded &&
        (previous.item.focusWaiting === true) === (item.item.focusWaiting === true) &&
        previous.item.taskPriority === item.item.taskPriority &&
        previous.item.focusBadgeKind === item.item.focusBadgeKind &&
        previous.item.lineupState === item.item.lineupState &&
        previous.item.rosterKey === item.item.rosterKey &&
        previous.item.rosterAction === item.item.rosterAction &&
        factoryRowStatesEqual(previous.item.factory, item.item.factory) &&
        focusFootersEqual(previous.item.focusFooter, item.item.focusFooter) &&
        groupRowsEqual(previous.item.outline, item.item.outline) &&
        previous.item.variant === item.item.variant &&
        previous.item.snoozed === item.item.snoozed &&
        previous.item.pinned === item.item.pinned &&
        (previous.item.highPriority === true) === (item.item.highPriority === true) &&
        previous.item.wokeAt === item.item.wokeAt &&
        previous.snoozeWakeLabelText === item.snoozeWakeLabelText &&
        previous.timeLabel === item.timeLabel &&
        previous.snoozePresetMinute === item.snoozePresetMinute &&
        previous.showTrailingDivider === item.showTrailingDivider &&
        previous.hasQueuedMessages === item.hasQueuedMessages &&
        previous.reorderSupported === item.reorderSupported &&
        previous.canMoveUp === item.canMoveUp &&
        previous.canMoveDown === item.canMoveDown
      );
    case "v2-pending":
      return (
        previous.type === "v2-pending" &&
        previous.key === item.key &&
        previous.pendingTask === item.pendingTask &&
        previous.showPendingDivider === item.showPendingDivider &&
        previous.showTrailingDivider === item.showTrailingDivider
      );
    case "v2-project-folder":
    case "v2-project-folder-more":
      return projectFolderListItemsAreEqual(previous, item);
    case "v2-working-shelf":
      return (
        previous.type === "v2-working-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
    case "v2-snoozed-shelf":
      return (
        previous.type === "v2-snoozed-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
    case "v2-settled-shelf":
      return (
        previous.type === "v2-settled-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
  }
}

function resolveThreadListV2ItemTimeLabel(
  item: ThreadListV2Item,
  showSnoozeWakeLabel: boolean,
  resolve: MessageResolver,
): string {
  const { thread, variant, snoozed } = item;
  if (showSnoozeWakeLabel) return "";
  if (
    variant !== "slim" &&
    (resolveThreadListV2RowStatus(thread) !== "ready" ||
      item.wokeAt !== null ||
      hasUnseenCompletion(thread))
  )
    return "";
  const settledTimestamp =
    variant === "slim" && !snoozed ? resolveSettledThreadTimestamp(thread) : null;
  return relativeTime(
    settledTimestamp ?? resolveThreadActivityTimestamp(thread) ?? thread.createdAt,
    undefined,
    resolve,
  );
}

export function buildThreadListV2ListItems(input: {
  readonly focus?: ThreadListV2Layout["focus"];
  /** Ready personal tasks and goals, listed above the Chats threads. */
  readonly personal?: PersonalTaskSection | undefined;
  readonly items: ReadonlyArray<ThreadListV2Item>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly projectFolders?: ThreadListV2Layout["projectFolders"];
  readonly workingCount?: number;
  readonly workingShelfExpanded?: boolean;
  readonly workingShelfHeaderIndex?: number | null;
  readonly snoozedCount?: number;
  readonly snoozedShelfExpanded?: boolean;
  readonly snoozedShelfHeaderIndex?: number | null;
  readonly settledCount?: number;
  readonly settledShelfExpanded?: boolean;
  readonly settledShelfHeaderIndex?: number | null;
  readonly snoozeLabelNow?: string;
  readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly pinReorderEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly activeReorderEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly workingShelfEnabled?: boolean;
  readonly queuedThreadKeys?: ReadonlySet<string>;
  readonly moveAvailability?: ReadonlyMap<string, ThreadMoveAvailability>;
  readonly shelfPreferencesLoading?: boolean;
  readonly resolve?: MessageResolver;
}): ThreadListV2ListItem[] {
  const resolve = input.resolve ?? m;
  const queuedThreadKeys = input.queuedThreadKeys?.size ? input.queuedThreadKeys : undefined;
  const threadItems = input.items.map((item): ThreadListV2ListItem => {
    const snoozeWakeLabelText =
      item.snoozed && item.thread.snoozedUntil != null && input.snoozeLabelNow !== undefined
        ? (item.countdown ??
          snoozeWakeLabel(item.thread.snoozedUntil, { now: input.snoozeLabelNow }, resolve))
        : undefined;
    // Put the clock on items so recycler equality limits ticks to rows displaying snooze preset times.
    const snoozePresetMinute =
      !item.snoozed &&
      input.snoozeLabelNow !== undefined &&
      (input.snoozeEnvironmentIds?.has(item.thread.environmentId) ?? true) &&
      canSnooze(item.thread, { now: input.snoozeLabelNow })
        ? input.snoozeLabelNow
        : undefined;
    const move =
      item.variant === "card"
        ? input.moveAvailability?.get(`${item.thread.environmentId}:${item.thread.id}`)
        : undefined;
    const reorderSupported =
      !item.snoozed &&
      (item.pinned
        ? input.pinReorderEnvironmentIds?.has(item.thread.environmentId) === true
        : input.workingShelfEnabled !== true &&
          input.activeReorderEnvironmentIds?.has(item.thread.environmentId) === true);
    return {
      type: "v2-thread",
      key: `v2-thread:${item.thread.environmentId}:${item.thread.id}`,
      item,
      snoozeWakeLabelText,
      timeLabel:
        item.countdown ??
        resolveThreadListV2ItemTimeLabel(item, snoozeWakeLabelText !== undefined, resolve),
      snoozePresetMinute,
      showTrailingDivider: false,
      hasQueuedMessages:
        queuedThreadKeys?.has(`${item.thread.environmentId}:${item.thread.id}`) === true,
      reorderSupported,
      canMoveUp: move?.canMoveUp === true,
      canMoveDown: move?.canMoveDown === true,
    };
  });
  if (input.focus) {
    const { view, expanded, recent } = input.focus;
    const row = (kind: FocusListItem["kind"]): FocusListItem => ({
      type: "v2-focus",
      key: "focus-" + kind,
      kind,
      view,
      expanded,
      recent,
    });
    const recentCount = view.settled.length;
    // The Factory Manager slot leads the lineup, and stays when the lineup is clear.
    const result: ThreadListV2ListItem[] = view.empty
      ? view.watchHealth
        ? [row("watch"), row("manager"), row("empty")]
        : [row("manager"), row("empty")]
      : view.watch.length || view.watchHealth
        ? [row("watch"), row("manager")]
        : [row("manager")];
    let index = 0;
    for (const lane of view.empty ? [] : factoryLanes) {
      // Nothing asks for you and nothing waits: the shelf would be a header over no rows.
      if (lane !== "now" && !view.shelves[lane].rows.length && view.shelves[lane].status === "live")
        continue;
      result.push(row(lane));
      for (const entry of visibleFocusRows(view, lane, expanded)) {
        // Thread items were built from the thread rows alone, so a task never takes one.
        if (entry.kind === "task") {
          result.push({ ...row("task"), key: "focus-" + focusRowKey(entry), task: entry });
          continue;
        }
        const item = threadItems[index++];
        if (item) result.push(item);
      }
      if (lane === "now" && expanded.now && view.shelves.now.status !== "loading")
        for (let slot = 0; slot < view.roster.emptySlots; slot++)
          result.push({ ...row("emptySlot"), key: "focus-empty-slot-" + slot });
      if (lane === "blocked" && expanded.blocked && view.extraBlocked.length)
        result.push(row("extraBlocked"));
    }
    if (view.signIn.length || view.retry.length) result.push(row("actions"));
    if (recentCount || recent) {
      result.push(row("recent"));
      const shown = recent?.expanded ? Math.min(recentCount, recent.limit) : 0;
      for (let at = 0; at < shown; at++) {
        const item = threadItems[index++];
        if (item) result.push(item);
      }
      if (recent?.expanded && (recentCount > shown || recent.older)) result.push(row("recentMore"));
    }
    return result;
  }
  const pendingItems = input.pendingTasks.map((pendingTask, index): ThreadListV2ListItem => ({
    type: "v2-pending",
    key: `v2-${pendingTask.key}`,
    pendingTask,
    showPendingDivider: index === 0,
    showTrailingDivider: false,
  }));
  const workingCount = input.workingCount ?? 0;
  const workingShelfHeaderIndex = input.workingShelfHeaderIndex ?? null;
  const snoozedCount = input.snoozedCount ?? 0;
  const snoozedShelfHeaderIndex = input.snoozedShelfHeaderIndex ?? null;
  const settledCount = input.settledCount ?? 0;
  const settledShelfHeaderIndex = input.settledShelfHeaderIndex ?? null;
  const snoozedEnd = settledShelfHeaderIndex ?? threadItems.length;
  const workingEnd = snoozedShelfHeaderIndex ?? snoozedEnd;
  const activeEnd = workingShelfHeaderIndex ?? workingEnd;
  const shelfDisabled = input.shelfPreferencesLoading === true;
  const result: ThreadListV2ListItem[] = [
    ...personalTaskListItems(input.personal),
    ...pendingItems,
    ...(input.projectFolders != null
      ? spliceProjectFolderListItems(threadItems, activeEnd, input.projectFolders, shelfDisabled)
      : threadItems.slice(0, activeEnd)),
  ];
  if (workingShelfHeaderIndex !== null && workingCount > 0) {
    result.push({
      type: "v2-working-shelf",
      key: "v2-working-shelf",
      count: workingCount,
      expanded: input.workingShelfExpanded === true,
      disabled: shelfDisabled,
    });
    result.push(...threadItems.slice(workingShelfHeaderIndex, workingEnd));
  }
  if (snoozedShelfHeaderIndex !== null && snoozedCount > 0) {
    result.push({
      type: "v2-snoozed-shelf",
      key: "v2-snoozed-shelf",
      count: snoozedCount,
      expanded: input.snoozedShelfExpanded === true,
      disabled: shelfDisabled,
    });
    result.push(...threadItems.slice(snoozedShelfHeaderIndex, snoozedEnd));
  }
  if (settledShelfHeaderIndex !== null && settledCount > 0) {
    result.push({
      type: "v2-settled-shelf",
      key: "v2-settled-shelf",
      count: settledCount,
      expanded: input.settledShelfExpanded !== false,
      disabled: shelfDisabled,
    });
    result.push(...threadItems.slice(settledShelfHeaderIndex));
  }
  return result.map((entry, index) => {
    if (entry.type !== "v2-thread" && entry.type !== "v2-pending") return entry;
    const next = result[index + 1];
    const showTrailingDivider =
      next?.type === "v2-thread" || (next?.type === "v2-pending" && !next.showPendingDivider);
    return showTrailingDivider === entry.showTrailingDivider
      ? entry
      : { ...entry, showTrailingDivider };
  });
}

function personalTaskListItems(section: PersonalTaskSection | undefined): PersonalTaskListItem[] {
  if (!section?.tasks.length) return [];
  const { tasks, expanded, allShown } = section;
  const hidden = allShown ? 0 : Math.max(0, tasks.length - PERSONAL_TASK_PREVIEW_COUNT);
  const base = { type: "v2-personal", count: tasks.length, hidden, expanded } as const;
  const items: PersonalTaskListItem[] = [{ ...base, key: "personal-header", kind: "header" }];
  if (!expanded) return items;
  for (const task of tasks.slice(0, tasks.length - hidden))
    items.push({ ...base, key: "personal-" + focusRowKey(task), kind: "task", task });
  if (tasks.length > PERSONAL_TASK_PREVIEW_COUNT)
    items.push({ ...base, key: "personal-more", kind: "more" });
  return items;
}

/** The Factory's shelves, top to bottom. Its queue holds everything outside the lineup. */
const factoryLanes = ["blocked", "now", "waiting"] as const satisfies readonly FocusLane[];

const sortSettledThreadsReusingLast = createMemoizedSettledThreadSorter<EnvironmentThreadShell>();

export function buildThreadListV2Items(input: {
  readonly resolve?: MessageResolver;
  readonly focus?:
    | {
        readonly servers: readonly FocusServer[];
        readonly expanded: FocusExpansion;
        readonly allThreads?: readonly EnvironmentThreadShell[];
        readonly roster?: FactoryRosterSettings;
        readonly recent?: FactoryRecentShelf;
      }
    | undefined;
  readonly pendingOrder?: PendingThreadOrder | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentId: EnvironmentId | null;
  readonly projectRefs?: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }> | null;
  readonly delegatedUnderParent?: ReadonlySet<string>;
  readonly searchQuery: string;
  readonly matchedThreadKeys?: ReadonlySet<string>;
  readonly projectTitleByKey?: ReadonlyMap<string, string>;
  readonly environmentLabelById?: ReadonlyMap<EnvironmentId, string>;
  readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly settledLimit?: number;
  readonly now: string;
  readonly workingShelfEnabled?: boolean;
  readonly workingShelfExpanded?: boolean;
  readonly projectFolders?: ThreadListV2ProjectFolders | null;
  readonly isWorking?: (thread: EnvironmentThreadShell) => boolean;
  readonly inboxReturnAt?: (thread: EnvironmentThreadShell) => number | undefined;
  readonly snoozedShelfExpanded?: boolean;
  readonly settledShelfExpanded?: boolean;
  readonly selectedThreadKey?: string | null;
  readonly queuedThreadKeys?: ReadonlySet<string>;
  readonly highPriorityThreadKeys?: ReadonlySet<string>;
  /** Whether the shelf may list a settled row yet; older settled rows load in pages. */
  readonly isListedSettled?: (thread: EnvironmentThreadShell) => boolean;
  /** Settled threads in scope that are not local (older settled threads not loaded). */
  readonly unloadedSettledCount?: number;
}): ThreadListV2Layout {
  const now = input.now;
  const pending =
    input.pendingOrder == null
      ? null
      : reconcilePendingThreadOrder(
          input.pendingOrder,
          getThreadListV2OrderedSection({
            ...input,
            section: input.pendingOrder.section,
            pendingOrder: null,
          }),
        );
  const scopedProjectKeys = input.projectRefs
    ? new Set(input.projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`))
    : null;
  const projectFolders = input.projectFolders ?? null;
  const workingShelfEnabled = input.workingShelfEnabled === true && projectFolders === null;
  const partition = partitionThreadList({
    threads: input.threads,
    now,
    environmentId: input.environmentId,
    scopedProjectKeys,
    delegatedUnderParent: input.delegatedUnderParent,
    settlementEnvironmentIds: input.settlementEnvironmentIds,
    snoozeEnvironmentIds: input.snoozeEnvironmentIds,
    queuedThreadKeys: input.queuedThreadKeys?.size ? input.queuedThreadKeys : undefined,
    workingShelfEnabled,
    sortActiveBySend: projectFolders !== null,
    isWorking: input.isWorking,
    inboxReturnAt: input.inboxReturnAt,
    sortSettled: sortSettledThreadsReusingLast,
  });

  const highPriorityThreadKeys = input.highPriorityThreadKeys;
  const isHighPriority = (thread: EnvironmentThreadShell) =>
    highPriorityThreadKeys?.has(`${thread.environmentId}:${thread.id}`) === true;
  const promoteHighPriority = (list: readonly EnvironmentThreadShell[]) => {
    if (!highPriorityThreadKeys || highPriorityThreadKeys.size === 0) return list;
    let hasHigh = false;
    for (const thread of list) {
      if (isHighPriority(thread)) {
        hasHigh = true;
        break;
      }
    }
    if (!hasHigh) return list;
    const high: EnvironmentThreadShell[] = [];
    const normal: EnvironmentThreadShell[] = [];
    for (const thread of list) {
      if (isHighPriority(thread)) high.push(thread);
      else normal.push(thread);
    }
    return [...high, ...normal];
  };

  if (foldSearchQuery(input.searchQuery).length > 0) {
    // Searching lists every match by rank across shelves, as the palette and
    // the web sidebar do, then threads listed for their messages in the
    // server's order. Each row keeps its shelf's look.
    const { titleMatches, contentMatches } = searchThreadList(
      filterSearchableThreads(partition.searchableThreads),
      input.searchQuery,
      input.matchedThreadKeys,
      Date.parse(now),
      {
        ...(input.projectTitleByKey === undefined
          ? {}
          : {
              projectTitleOf: (thread) =>
                input.projectTitleByKey?.get(`${thread.environmentId}:${thread.projectId}`) ?? null,
            }),
        ...(input.environmentLabelById === undefined
          ? {}
          : {
              environmentLabelOf: (thread) =>
                input.environmentLabelById?.get(thread.environmentId) ?? null,
            }),
      },
    );
    const contentOnlyThreadKeys = new Set(
      contentMatches.map((thread) =>
        threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
      ),
    );
    const slim = new Set([...partition.snoozedThreads, ...partition.settledThreads]);
    const snoozedThreads = new Set(partition.snoozedThreads);
    const pinnedThreads = new Set(partition.pinnedThreads);
    const results = [...titleMatches, ...contentMatches];
    return {
      items: results.map((thread, index) => ({
        thread,
        variant: slim.has(thread) ? "slim" : "card",
        snoozed: snoozedThreads.has(thread),
        pinned: pinnedThreads.has(thread),
        highPriority: isHighPriority(thread),
        wokeAt: slim.has(thread) ? null : resolveThreadListV2WokeAt(thread, { now }),
        isLast: index === results.length - 1,
      })),
      hiddenSettledCount: 0,
      listedSettledThreads: [],
      workingCount: 0,
      workingShelfHeaderIndex: null,
      snoozedCount: 0,
      snoozedShelfHeaderIndex: null,
      settledCount: 0,
      settledShelfHeaderIndex: null,
      nextSnoozeWakeAt: partition.nextSnoozeWakeAt,
      contentOnlyThreadKeys,
    };
  }

  if (input.focus) {
    const { servers, expanded } = input.focus;
    const view = selectFocus({
      servers,
      threads: partition.searchableThreads,
      allThreads: input.focus.allThreads ?? input.threads,
      highPriorityThreadKeys: input.highPriorityThreadKeys,
      scopedProjectKeys,
      environmentId: input.environmentId,
      ...(input.focus.roster ? { roster: input.focus.roster } : {}),
      now,
    });
    const open = rosterHasOpenSlot(view.roster);
    const snoozed = new Set(partition.snoozedThreads);
    const recent = input.focus.recent;
    const recentThreads = recent?.expanded ? view.settled.slice(0, recent.limit) : [];
    return {
      focus: { view, expanded, recent },
      items: [
        ...factoryLanes.flatMap((lane) => {
          // Tasks waiting to start are list items of their own, see buildThreadListV2ListItems.
          const rows = visibleFocusRows(view, lane, expanded).filter(isFocusThreadRow);
          return rows.map((row, index): ThreadListV2Item => {
            const { thread, receded, deadlineAt } = row;
            const focusWaiting = Boolean(focusWaitingReason(row, lane));
            const taskDone = row.taskCompleted === true;
            const focusFooter: ThreadListV2FocusFooter | undefined =
              lane !== "blocked" && row.badgeKind === "review"
                ? { kind: "brief", row }
                : focusWaiting
                  ? { kind: "waitingOn", row }
                  : undefined;
            return {
              thread,
              variant: "card",
              snoozed: snoozed.has(thread),
              // Pins and High Priority order the Chats list. The Factory orders by lineup and queue.
              pinned: false,
              highPriority: false,
              wokeAt: resolveThreadListV2WokeAt(thread, { now }),
              isLast: index === rows.length - 1,
              receded,
              focusWaiting,
              taskPriority: taskPriorityTag(row.priority, row.errand),
              focusBadgeKind: row.badgeKind,
              lineupState: row.lineupState,
              rosterKey: row.rosterKey,
              rosterAction: row.inRoster
                ? taskDone
                  ? "unlock"
                  : "remove"
                : open
                  ? "add"
                  : undefined,
              factory: {
                shelf: row.inRoster ? "lineup" : lane === "blocked" ? "blocked" : "queue",
                taskDone,
                locked: row.inRoster,
                queuePinned: !row.inRoster && row.queuePinned === true,
                queuePromoted: !row.inRoster && Boolean(row.queueTopAt),
              },
              focusFooter,
              countdown: taskDone
                ? null
                : ((row.badgeKind ? null : focusCountdown(deadlineAt, now, input.resolve)?.text) ??
                  (focusWaiting ? null : focusRowLabel(row, input.resolve))),
            };
          });
        }),
        ...recentThreads.map((thread, index): ThreadListV2Item => ({
          thread,
          variant: "slim",
          snoozed: false,
          pinned: false,
          highPriority: false,
          wokeAt: null,
          isLast: index === recentThreads.length - 1,
          factory: {
            shelf: "recent",
            taskDone: true,
            locked: false,
            queuePinned: false,
            queuePromoted: false,
          },
        })),
      ],
      hiddenSettledCount: 0,
      listedSettledThreads: [],
      workingCount: 0,
      workingShelfHeaderIndex: null,
      snoozedCount: 0,
      snoozedShelfHeaderIndex: null,
      settledCount: 0,
      settledShelfHeaderIndex: null,
      nextSnoozeWakeAt: partition.nextSnoozeWakeAt,
      contentOnlyThreadKeys: new Set(),
    };
  }

  // A pending reorder can split a group, so its members are put back together.
  const orderedPinned = adjacentGroupMembers(
    applyPendingThreadOrder(partition.pinnedThreads, "pinned", pending),
  );
  const orderedActive = promoteHighPriority(
    projectFolders !== null || workingShelfEnabled
      ? partition.activeThreads
      : adjacentGroupMembers(
          applyPendingThreadOrder(partition.activeThreads, "active", pending),
          true,
        ),
  );
  const selectedThreadKey = input.selectedThreadKey ?? null;
  const shelves = deriveThreadListShelves({
    workingThreads: promoteHighPriority(partition.workingThreads),
    snoozedThreads: partition.snoozedThreads,
    settledThreads: partition.settledThreads,
    workingShelfExpanded: input.workingShelfExpanded === true,
    snoozedShelfExpanded: input.snoozedShelfExpanded === true,
    settledShelfExpanded: input.settledShelfExpanded !== false,
    workingRouteThreadKey: selectedThreadKey,
    parkedRouteThreadKey: selectedThreadKey,
    settledLimit: input.settledLimit ?? Number.POSITIVE_INFINITY,
    isListedSettled: input.isListedSettled,
    unloadedSettledCount: input.unloadedSettledCount,
  });

  const items: ThreadListV2Item[] = [];
  const orderedPinnedGroups = threadGroupRows(orderedPinned);
  for (const thread of orderedPinned) {
    items.push({
      thread,
      outline: orderedPinnedGroups.get(thread),
      variant: "card",
      snoozed: false,
      pinned: thread.pinnedAt != null,
      highPriority: isHighPriority(thread),
      wokeAt: resolveThreadListV2WokeAt(thread, { now }),
      isLast: false,
    });
  }
  const builtFolders =
    projectFolders === null
      ? null
      : buildProjectFolderSections({
          projectFolders,
          activeThreads: orderedActive,
          startIndex: items.length,
          selectedThreadKey,
        });
  const orderedActiveGroups = builtFolders ? null : threadGroupRows(orderedActive);
  for (const thread of builtFolders ? builtFolders.visibleThreads : orderedActive) {
    items.push({
      thread,
      outline: orderedActiveGroups?.get(thread),
      variant: builtFolders ? "folder" : "card",
      snoozed: false,
      pinned: thread.pinnedAt != null,
      highPriority: isHighPriority(thread),
      wokeAt: resolveThreadListV2WokeAt(thread, { now }),
      isLast: false,
    });
  }
  const workingShelfHeaderIndex = shelves.workingCount > 0 ? items.length : null;
  const visibleWorkingThreadsGroups = threadGroupRows(shelves.visibleWorkingThreads);
  for (const thread of shelves.visibleWorkingThreads) {
    items.push({
      thread,
      outline: visibleWorkingThreadsGroups.get(thread),
      variant: "card",
      snoozed: false,
      pinned: thread.pinnedAt != null,
      highPriority: isHighPriority(thread),
      wokeAt: resolveThreadListV2WokeAt(thread, { now }),
      isLast: false,
    });
  }
  const snoozedShelfHeaderIndex = shelves.snoozedCount > 0 ? items.length : null;
  const visibleSnoozedThreadsGroups = threadGroupRows(shelves.visibleSnoozedThreads);
  for (const thread of shelves.visibleSnoozedThreads) {
    items.push({
      thread,
      outline: visibleSnoozedThreadsGroups.get(thread),
      variant: "slim",
      snoozed: true,
      pinned: false,
      highPriority: isHighPriority(thread),
      wokeAt: null,
      isLast: false,
    });
  }
  const settledShelfHeaderIndex = shelves.settledCount > 0 ? items.length : null;
  const renderedSettledThreadsGroups = threadGroupRows(
    shelves.renderedSettledThreads,
    partition.settledThreads,
  );
  for (const thread of shelves.renderedSettledThreads) {
    items.push({
      thread,
      outline: renderedSettledThreadsGroups.get(thread),
      variant: "slim",
      snoozed: false,
      pinned: false,
      highPriority: isHighPriority(thread),
      wokeAt: null,
      isLast: false,
    });
  }
  const last = items.at(-1);
  if (last) {
    items[items.length - 1] = { ...last, isLast: true };
  }
  return {
    items,
    projectFolders: builtFolders?.folders ?? null,
    hiddenSettledCount: shelves.hiddenSettledCount,
    listedSettledThreads: shelves.listedSettledThreads,
    workingCount: shelves.workingCount,
    workingShelfHeaderIndex,
    snoozedCount: shelves.snoozedCount,
    snoozedShelfHeaderIndex,
    settledCount: shelves.settledCount,
    settledShelfHeaderIndex,
    nextSnoozeWakeAt: partition.nextSnoozeWakeAt,
    contentOnlyThreadKeys: new Set<string>(),
  };
}
