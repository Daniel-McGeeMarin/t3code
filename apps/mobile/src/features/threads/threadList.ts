import {
  adjacentGroupMembers,
  threadGroupIcons,
  groupRowsEqual,
  type ThreadGroupRow,
} from "@t3tools/client-runtime/state/thread-groups";
import { type M, mSource, msg, plural, part as gtPart } from "gt-react-native";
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
  type FocusScopedProject,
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
  layoutThreadGroupSection,
  layoutThreadListRowMenuActions,
  partitionThreadList,
  threadGroupHeadingsEqual,
  withThreadGroupHeadings,
  type ThreadListSection,
  type ThreadListGroupHeading,
  type ThreadListGroupHeadingPlacement,
  type ThreadListGroupListItem,
  projectFolderListItemsAreEqual,
  resolveThreadListSection,
  searchThreadList,
  spliceProjectFolderListItems,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
  type ThreadListProjectFolder,
  type ThreadListProjectFolderListItem,
  type ThreadListProjectFolderMoreListItem,
  type ThreadListProjectFolders,
  type ThreadListVariant,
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
import type { MessageResolver } from "../../i18n/messages";

import {
  applyPendingThreadOrder,
  reconcilePendingThreadOrder,
  type PendingThreadOrder,
} from "./threadOrder";

export const threadListInboxReturns = createInboxReturnTracker();

export function resolveThreadListProviderStack(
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

export type { ThreadListStatus };

/**
 * Presets for a row's snooze menu, read at the list's minute instead of the
 * clock: the compiler keys a row's memo on its inputs, so a clock read inside
 * it would keep the times from the row's first render.
 */
export function resolveThreadListSnoozePresets(
  input: {
    readonly secondary: "snooze" | null;
    readonly now: string;
    readonly presets: ReadonlyArray<SnoozePresetSetting> | undefined;
  },
  resolve: MessageResolver = mSource,
): ReadonlyArray<SnoozePreset> {
  return input.secondary === "snooze"
    ? resolveSnoozePresets(new Date(input.now), presetOptions(input.presets), resolve)
    : [];
}

export function resolveThreadListSnoozePresetsByEnvironment(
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

export function resolveThreadListSnoozeMenuSelection(
  input: {
    readonly event: string;
    readonly displayedPresets: ReadonlyArray<SnoozePreset>;
    readonly now: Date;
    readonly presets: ReadonlyArray<SnoozePresetSetting> | undefined;
  },
  m: M,
):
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

export { layoutThreadListRowMenuActions };

export function resolveThreadListSnoozeGateExpiryMs(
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
export function threadListLayoutTime(input: {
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

export { THREAD_LIST_SETTLED_INITIAL_COUNT, THREAD_LIST_SETTLED_PAGE_COUNT };

export { hasUnseenCompletion as threadHasUnseenCompletion };

export function resolveThreadListWokeAt(
  thread: EnvironmentThreadShell,
  options: { readonly now: string },
): string | null {
  // Older servers cannot persist an acknowledgement.
  if (thread.lastVisitedAt === undefined || thread.settledOverride === "settled") return null;
  const wokeAt = threadWokeAt(thread, options);
  if (wokeAt === null) return null;
  const wokeAtMs = Date.parse(wokeAt);
  const lastVisitedAtMs = Date.parse(thread.lastVisitedAt ?? "");
  return !Number.isNaN(wokeAtMs) && (Number.isNaN(lastVisitedAtMs) || lastVisitedAtMs < wokeAtMs)
    ? wokeAt
    : null;
}

export { resolveThreadListStatus, resolveThreadListRowStatus };

export function threadListShowMoreAccessibilityLabel(
  hiddenCount: number,
  resolve: MessageResolver = mSource,
): string {
  return resolve(
    msg`${plural(
      { count: Math.min(hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT) },
      {
        one: gtPart`Show ${{ count: Math.min(hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more settled thread`,
        other: gtPart`Show ${{ count: Math.min(hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more settled threads`,
      },
    )}`,
  );
}

export function threadListRowAccessibilityLabel(
  input: {
    readonly title: string;
    readonly variant: ThreadListVariant;
    readonly woke: boolean;
    readonly statusLabel: string | undefined;
    readonly timeLabel: string;
    readonly snoozeWakeLabel: string | undefined;
    readonly providerNameLabel: string | null;
    readonly hasQueuedMessages: boolean;
    readonly regeneratingTitle: boolean;
  },
  resolve: MessageResolver = mSource,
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

export function getThreadListOrderedSection(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly section: "pinned" | "active";
  readonly pendingOrder?: PendingThreadOrder | null;
  readonly now: string;
  readonly delegatedUnderParent?: ReadonlySet<string>;
  readonly queuedThreadKeys?: ReadonlySet<string>;
}): EnvironmentThreadShell[] {
  const queuedThreadKeys = input.queuedThreadKeys?.size ? input.queuedThreadKeys : undefined;
  const visible = filterVisibleThreadListThreads(input.threads, {
    delegatedUnderParent: input.delegatedUnderParent,
  });
  const threads = visible.filter((thread) => {
    const snoozed = effectiveSnoozed(thread, { now: input.now });
    const settled =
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

export interface ThreadListItem {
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
  readonly focusFooter?: ThreadListFocusFooter | undefined;
  readonly countdown?: string | null;
  readonly outline?: ThreadGroupRow | undefined;
  /** The last row its group's heading lists. */
  readonly groupEnd?: boolean;
  /** Its group holds the selected thread. */
  readonly groupActive?: boolean;
  readonly thread: EnvironmentThreadShell;
  readonly variant: ThreadListVariant;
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
export interface ThreadListFocusFooter {
  readonly kind: "brief" | "waitingOn";
  readonly row: FocusThreadRow;
}

/** Rows are rebuilt on every clock tick, so compare what the footer shows, not the row object. */
function focusFootersEqual(
  a: ThreadListFocusFooter | undefined,
  b: ThreadListFocusFooter | undefined,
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

/** Join or leave the lineup, or release a finished member to Lineup history. */
export type FactoryRosterAction = "add" | "remove" | "unlock";

export interface FactoryRowState {
  readonly shelf: "lineup" | "blocked" | "queue";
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

/** Lineup history and Factory logs, the two shelves that close the Factory list. Both start closed. */
export interface FactoryHistoryExpansion {
  readonly lineupHistory: boolean;
  readonly factoryLogs: boolean;
}
export const defaultFactoryHistoryExpansion: FactoryHistoryExpansion = {
  lineupHistory: false,
  factoryLogs: false,
};

export interface ThreadListLayout {
  readonly focus?:
    | { view: FocusView; expanded: FocusExpansion; history: FactoryHistoryExpansion }
    | undefined;
  readonly items: ThreadListItem[];
  readonly projectFolders?: ReadonlyArray<ThreadListProjectFolder> | null;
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
  /** In list order. */
  readonly groupHeadings?: ReadonlyArray<ThreadListGroupHeadingPlacement>;
}

export interface ThreadListThreadRow {
  readonly type: "list-thread";
  readonly key: string;
  readonly item: ThreadListItem;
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

export interface ThreadListPendingListItem {
  readonly type: "list-pending";
  readonly key: string;
  readonly pendingTask: PendingNewTask;
  readonly showPendingDivider: boolean;
  readonly showTrailingDivider: boolean;
}

export interface ThreadListWorkingShelfListItem {
  readonly type: "list-working-shelf";
  readonly key: "list-working-shelf";
  readonly count: number;
  readonly expanded: boolean;
  readonly disabled: boolean;
}

export interface ThreadListSnoozedShelfListItem {
  readonly type: "list-snoozed-shelf";
  readonly key: "list-snoozed-shelf";
  readonly count: number;
  readonly expanded: boolean;
  /** Include disabled state in item equality; recycled cells ignore render-closure updates. */
  readonly disabled: boolean;
}

export interface ThreadListSettledShelfListItem {
  readonly type: "list-settled-shelf";
  readonly key: "list-settled-shelf";
  readonly count: number;
  readonly expanded: boolean;
  readonly disabled: boolean;
}

export interface FocusListItem {
  readonly type: "list-focus";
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
    | "lineupHistory"
    | "factoryLogs";
  /** A ready task with no chat yet, listed among the threads of its shelf. */
  readonly task?: FocusTaskRow;
  readonly view: FocusView;
  readonly expanded: FocusExpansion;
  /** On the item so a recycled cell redraws when either shelf opens or closes. */
  readonly history: FactoryHistoryExpansion;
}

/** The Chats list's ready personal tasks and goals: a header, its rows, and a "Show more" row. */
export interface PersonalTaskListItem {
  readonly type: "list-personal";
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

export type ThreadListRowItem =
  | FocusListItem
  | PersonalTaskListItem
  | ThreadListThreadRow
  | ThreadListGroupListItem
  | ThreadListPendingListItem
  | ThreadListProjectFolderListItem
  | ThreadListProjectFolderMoreListItem
  | ThreadListWorkingShelfListItem
  | ThreadListSnoozedShelfListItem
  | ThreadListSettledShelfListItem;

export function isThreadListRowItem(value: { readonly type: string }): value is ThreadListRowItem {
  return (
    value.type === "list-focus" ||
    value.type === "list-personal" ||
    value.type === "list-thread" ||
    value.type === "list-group" ||
    value.type === "list-pending" ||
    value.type === "list-project-folder" ||
    value.type === "list-project-folder-more" ||
    value.type === "list-working-shelf" ||
    value.type === "list-snoozed-shelf" ||
    value.type === "list-settled-shelf"
  );
}

/** Compare rebuilt items by content so minute ticks and partition runs do not re-render every mounted row. */
export function threadListRowsAreEqual(
  previous: ThreadListRowItem,
  item: ThreadListRowItem,
): boolean {
  switch (item.type) {
    case "list-focus":
      return (
        previous.type === "list-focus" &&
        previous.key === item.key &&
        previous.view === item.view &&
        previous.expanded === item.expanded &&
        previous.history === item.history
      );
    case "list-personal":
      return (
        previous.type === "list-personal" &&
        previous.key === item.key &&
        previous.count === item.count &&
        previous.hidden === item.hidden &&
        previous.expanded === item.expanded &&
        previous.task === item.task
      );
    case "list-thread":
      return (
        previous.type === "list-thread" &&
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
        previous.item.groupEnd === item.item.groupEnd &&
        previous.item.groupActive === item.item.groupActive &&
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
    case "list-group":
      return (
        previous.type === "list-group" &&
        previous.sharedWakeLabelText === item.sharedWakeLabelText &&
        threadGroupHeadingsEqual(previous.heading, item.heading)
      );
    case "list-pending":
      return (
        previous.type === "list-pending" &&
        previous.key === item.key &&
        previous.pendingTask === item.pendingTask &&
        previous.showPendingDivider === item.showPendingDivider &&
        previous.showTrailingDivider === item.showTrailingDivider
      );
    case "list-project-folder":
    case "list-project-folder-more":
      return projectFolderListItemsAreEqual(previous, item);
    case "list-working-shelf":
      return (
        previous.type === "list-working-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
    case "list-snoozed-shelf":
      return (
        previous.type === "list-snoozed-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
    case "list-settled-shelf":
      return (
        previous.type === "list-settled-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
  }
}

function resolveThreadListItemTimeLabel(
  item: ThreadListItem,
  showSnoozeWakeLabel: boolean,
  resolve: MessageResolver,
): string {
  const { thread, variant, snoozed } = item;
  if (showSnoozeWakeLabel) return "";
  if (
    variant !== "slim" &&
    (resolveThreadListRowStatus(thread) !== "ready" ||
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

export function buildThreadListRowItems(input: {
  readonly focus?: ThreadListLayout["focus"];
  /** Ready personal tasks and goals, listed above the Chats threads. */
  readonly personal?: PersonalTaskSection | undefined;
  readonly items: ReadonlyArray<ThreadListItem>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly projectFolders?: ThreadListLayout["projectFolders"];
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
  readonly groupHeadings?: ThreadListLayout["groupHeadings"];
  readonly resolve?: MessageResolver;
}): ThreadListRowItem[] {
  const resolve = input.resolve ?? mSource;
  const queuedThreadKeys = input.queuedThreadKeys?.size ? input.queuedThreadKeys : undefined;
  const headings = input.groupHeadings ?? [];
  // A Snoozed heading that shows one wake time for its rows replaces their own labels.
  const sharedWakeGroups = new Set(
    headings.flatMap(({ heading }) => (heading.sharedWakeAt !== null ? [heading.group.id] : [])),
  );
  const threadItems = input.items.map((item): ThreadListRowItem => {
    const snoozeWakeLabelText =
      item.snoozed &&
      item.thread.snoozedUntil != null &&
      input.snoozeLabelNow !== undefined &&
      !(item.thread.group && sharedWakeGroups.has(item.thread.group.id))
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
      type: "list-thread",
      key: `list-thread:${item.thread.environmentId}:${item.thread.id}`,
      item,
      snoozeWakeLabelText,
      timeLabel:
        item.countdown ??
        resolveThreadListItemTimeLabel(item, snoozeWakeLabelText !== undefined, resolve),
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
    const { view, expanded, history } = input.focus;
    const row = (kind: FocusListItem["kind"]): FocusListItem => ({
      type: "list-focus",
      key: "focus-" + kind,
      kind,
      view,
      expanded,
      history,
    });
    // The Factory Manager slot leads the lineup, and stays when the lineup is clear.
    const result: ThreadListRowItem[] = view.empty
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
    // The two history shelves always close the list. Each draws its own rows when opened.
    result.push(row("lineupHistory"), row("factoryLogs"));
    return result;
  }
  const pendingItems = input.pendingTasks.map((pendingTask, index): ThreadListRowItem => ({
    type: "list-pending",
    key: `list-${pendingTask.key}`,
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
  const toGroupItem = (heading: ThreadListGroupHeading): ThreadListGroupListItem => ({
    type: "list-group",
    key: `list-${heading.key}`,
    heading,
    sharedWakeLabelText:
      heading.sharedWakeAt !== null && input.snoozeLabelNow !== undefined
        ? snoozeWakeLabel(heading.sharedWakeAt, { now: input.snoozeLabelNow }, resolve)
        : undefined,
  });
  const section = (start: number, end: number, sections: ReadonlyArray<ThreadListSection>) =>
    withThreadGroupHeadings(threadItems, start, end, headings, sections, toGroupItem);
  const folders = input.projectFolders;
  // Folders list only the active section, whose rows have no headings.
  const pinnedEnd = folders?.[0]?.startIndex ?? activeEnd;
  const result: ThreadListRowItem[] = [
    ...personalTaskListItems(input.personal),
    ...pendingItems,
    ...(folders != null
      ? [
          ...section(0, pinnedEnd, ["pinned"]),
          ...spliceProjectFolderListItems(threadItems, activeEnd, folders, shelfDisabled).slice(
            pinnedEnd,
          ),
        ]
      : section(0, activeEnd, ["pinned", "active"])),
  ];
  if (workingShelfHeaderIndex !== null && workingCount > 0) {
    result.push({
      type: "list-working-shelf",
      key: "list-working-shelf",
      count: workingCount,
      expanded: input.workingShelfExpanded === true,
      disabled: shelfDisabled,
    });
    result.push(...section(workingShelfHeaderIndex, workingEnd, ["working"]));
  }
  if (snoozedShelfHeaderIndex !== null && snoozedCount > 0) {
    result.push({
      type: "list-snoozed-shelf",
      key: "list-snoozed-shelf",
      count: snoozedCount,
      expanded: input.snoozedShelfExpanded === true,
      disabled: shelfDisabled,
    });
    result.push(...section(snoozedShelfHeaderIndex, snoozedEnd, ["snoozed"]));
  }
  if (settledShelfHeaderIndex !== null && settledCount > 0) {
    result.push({
      type: "list-settled-shelf",
      key: "list-settled-shelf",
      count: settledCount,
      expanded: input.settledShelfExpanded !== false,
      disabled: shelfDisabled,
    });
    result.push(...section(settledShelfHeaderIndex, threadItems.length, ["settled"]));
  }
  return result.map((entry, index) => {
    if (entry.type !== "list-thread" && entry.type !== "list-pending") return entry;
    const next = result[index + 1];
    const showTrailingDivider =
      next?.type === "list-thread" || (next?.type === "list-pending" && !next.showPendingDivider);
    return showTrailingDivider === entry.showTrailingDivider
      ? entry
      : { ...entry, showTrailingDivider };
  });
}

function personalTaskListItems(section: PersonalTaskSection | undefined): PersonalTaskListItem[] {
  if (!section?.tasks.length) return [];
  const { tasks, expanded, allShown } = section;
  const hidden = allShown ? 0 : Math.max(0, tasks.length - PERSONAL_TASK_PREVIEW_COUNT);
  const base = { type: "list-personal", count: tasks.length, hidden, expanded } as const;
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

export function buildThreadListItems(input: {
  readonly resolve?: MessageResolver;
  readonly focus?:
    | {
        readonly servers: readonly FocusServer[];
        readonly expanded: FocusExpansion;
        readonly allThreads?: readonly EnvironmentThreadShell[];
        readonly roster?: FactoryRosterSettings;
        readonly history?: FactoryHistoryExpansion;
      }
    | undefined;
  readonly pendingOrder?: PendingThreadOrder | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentId: EnvironmentId | null;
  readonly projectRefs?: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }> | null;
  readonly scopedProjects?: readonly FocusScopedProject[] | null;
  readonly delegatedUnderParent?: ReadonlySet<string>;
  readonly searchQuery: string;
  readonly matchedThreadKeys?: ReadonlySet<string>;
  readonly projectTitleByKey?: ReadonlyMap<string, string>;
  readonly environmentLabelById?: ReadonlyMap<EnvironmentId, string>;
  readonly settledLimit?: number;
  readonly now: string;
  readonly workingShelfEnabled?: boolean;
  readonly workingShelfExpanded?: boolean;
  readonly projectFolders?: ThreadListProjectFolders | null;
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
  /** Groups toggled away from how their section starts (see threadGroupCollapseKey). */
  readonly toggledGroupKeys?: ReadonlySet<string>;
}): ThreadListLayout {
  const now = input.now;
  const pending =
    input.pendingOrder == null
      ? null
      : reconcilePendingThreadOrder(
          input.pendingOrder,
          getThreadListOrderedSection({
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
        wokeAt: slim.has(thread) ? null : resolveThreadListWokeAt(thread, { now }),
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
      projects: input.scopedProjects,
      environmentId: input.environmentId,
      ...(input.focus.roster ? { roster: input.focus.roster } : {}),
      now,
    });
    const open = rosterHasOpenSlot(view.roster);
    const snoozed = new Set(partition.snoozedThreads);
    return {
      focus: { view, expanded, history: input.focus.history ?? defaultFactoryHistoryExpansion },
      items: factoryLanes.flatMap((lane) => {
        // Tasks waiting to start are list items of their own, see buildThreadListRowItems.
        const rows = visibleFocusRows(view, lane, expanded).filter(isFocusThreadRow);
        return rows.map((row, index): ThreadListItem => {
          const { thread, receded, deadlineAt } = row;
          const focusWaiting = Boolean(focusWaitingReason(row, lane));
          const taskDone = row.taskCompleted === true;
          const focusFooter: ThreadListFocusFooter | undefined =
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
            wokeAt: resolveThreadListWokeAt(thread, { now }),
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

  const items: ThreadListItem[] = [];
  const groupHeadings: ThreadListGroupHeadingPlacement[] = [];
  const groupIcons = threadGroupIcons(input.threads);
  const push = (
    section: ThreadListSection,
    listed: ReadonlyArray<EnvironmentThreadShell>,
    shape: Pick<ThreadListItem, "variant" | "snoozed" | "pinned">,
    loaded: ReadonlyArray<EnvironmentThreadShell> | null = listed,
  ) => {
    // A closed shelf keeps only the open thread. Its group cannot expand until the shelf opens.
    const grouped =
      loaded === null || shape.variant === "folder"
        ? { threads: listed, outlines: null, headings: [], ends: null, activeIds: null }
        : layoutThreadGroupSection({
            threads: listed,
            groupIcons,
            loaded,
            section,
            startIndex: items.length,
            toggledGroupKeys: input.toggledGroupKeys,
            selectedThreadKey,
          });
    groupHeadings.push(...grouped.headings);
    for (const thread of grouped.threads) {
      items.push({
        thread,
        outline: grouped.outlines?.get(thread),
        ...(grouped.ends?.has(thread) ? { groupEnd: true } : {}),
        ...(thread.group && grouped.activeIds?.has(thread.group.id) ? { groupActive: true } : {}),
        ...shape,
        // A pinned group brings its unpinned members into Pinned.
        pinned: shape.pinned && thread.pinnedAt != null,
        highPriority: isHighPriority(thread),
        wokeAt: shape.variant !== "slim" ? resolveThreadListWokeAt(thread, { now }) : null,
        isLast: false,
      });
    }
  };
  push("pinned", orderedPinned, { variant: "card", snoozed: false, pinned: true });
  const builtFolders =
    projectFolders === null
      ? null
      : buildProjectFolderSections({
          projectFolders,
          activeThreads: orderedActive,
          startIndex: items.length,
          selectedThreadKey,
        });
  if (builtFolders) {
    push("active", builtFolders.visibleThreads, {
      variant: "folder",
      snoozed: false,
      pinned: false,
    });
  } else {
    push("active", orderedActive, { variant: "card", snoozed: false, pinned: false });
  }
  const workingShelfHeaderIndex = shelves.workingCount > 0 ? items.length : null;
  push(
    "working",
    shelves.visibleWorkingThreads,
    { variant: "card", snoozed: false, pinned: false },
    input.workingShelfExpanded ? partition.workingThreads : null,
  );
  const snoozedShelfHeaderIndex = shelves.snoozedCount > 0 ? items.length : null;
  push(
    "snoozed",
    shelves.visibleSnoozedThreads,
    { variant: "slim", snoozed: true, pinned: false },
    input.snoozedShelfExpanded ? partition.snoozedThreads : null,
  );
  const settledShelfHeaderIndex = shelves.settledCount > 0 ? items.length : null;
  push(
    "settled",
    shelves.renderedSettledThreads,
    { variant: "slim", snoozed: false, pinned: false },
    input.settledShelfExpanded !== false ? partition.settledThreads : null,
  );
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
    groupHeadings,
  };
}
