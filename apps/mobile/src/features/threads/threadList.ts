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
import { foldSearchQuery } from "@t3tools/shared/paletteSearch";
export {
  resolveThreadListRowStatus,
  threadHasUnseenCompletion,
} from "@t3tools/client-runtime/state/thread-list";
import {
  buildThreadListItems as buildSharedItems,
  buildThreadListRowItems as buildSharedRows,
  threadListRowsAreEqual as sharedRowsAreEqual,
  partitionThreadList,
  resolveThreadListWokeAt,
  threadListMinute,
  withActiveMoreRow,
  type ThreadListActiveMoreListItem,
  type ThreadListItem as SharedThreadListItem,
  type ThreadListLayout as SharedThreadListLayout,
  type ThreadListThreadRow,
  THREAD_LIST_SETTLED_PAGE_COUNT,
  type ThreadListRowItem as SharedThreadListRowItem,
  type ThreadListVariant,
} from "@t3tools/client-runtime/state/thread-list";
import {
  resolveSnoozePresets,
  type SnoozePreset,
} from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FactoryRosterSettings, SnoozePresetSetting } from "@t3tools/contracts/settings";
import { mSource, msg, part as gtPart, plural } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";

export type ThreadListRowItem =
  | FocusListItem
  | PersonalTaskListItem
  | ThreadListActiveMoreListItem
  | (ThreadListThreadRow & { readonly item: ThreadListItem })
  | Exclude<SharedThreadListRowItem<PendingNewTask>, ThreadListThreadRow>;

export function isThreadListRowItem(value: { readonly type: string }): value is ThreadListRowItem {
  return (
    value.type === "list-focus" ||
    value.type === "list-personal" ||
    value.type === "list-thread" ||
    value.type === "list-group" ||
    value.type === "list-pending" ||
    value.type === "list-project-folder" ||
    value.type === "list-project-folder-more" ||
    value.type === "list-active-more" ||
    value.type === "list-working-shelf" ||
    value.type === "list-snoozed-shelf" ||
    value.type === "list-settled-shelf"
  );
}

// `selectFocus` counts a chat as one being steered for this long after its user's message.
const FOCUS_STEERING_MS = 120_000;

const focusClockEdges: readonly {
  readonly at: (thread: EnvironmentThreadShell) => string | null | undefined;
  readonly afterMs: number;
}[] = [
  { at: (thread) => thread.snoozedUntil, afterMs: 0 },
  { at: (thread) => thread.latestUserAuthoredMessageAt, afterMs: 0 },
  { at: (thread) => thread.latestUserAuthoredMessageAt, afterMs: FOCUS_STEERING_MS },
  {
    at: ({ latestRun }) => latestRun?.startedAt ?? latestRun?.requestedAt,
    afterMs: FOCUS_STEERING_MS,
  },
];

/**
 * When time alone last changed the Factory list, and when it next will. Nothing in the list
 * depends on the clock between the two, so every minute in between can share one build.
 */
export function threadListFocusClock(
  lists: readonly (readonly EnvironmentThreadShell[])[],
  nowMs: number,
): { readonly at: string; readonly next: number | null } {
  let previous = Number.NEGATIVE_INFINITY;
  let next = Number.POSITIVE_INFINITY;
  for (const { at, afterMs } of focusClockEdges) {
    // Shells hold UTC ISO strings, which sort as they are. Parsing thousands of them costs more.
    const cutoff = new Date(nowMs - afterMs).toISOString();
    let past = "";
    let future = "";
    for (const list of lists) {
      for (const thread of list) {
        const edge = at(thread);
        if (!edge) continue;
        if (edge <= cutoff) {
          if (edge > past) past = edge;
        } else if (future === "" || edge < future) future = edge;
      }
    }
    if (past) previous = Math.max(previous, Date.parse(past) + afterMs);
    if (future) next = Math.min(next, Date.parse(future) + afterMs);
  }
  const at = Number.isFinite(previous) ? previous : Number.isFinite(next) ? next - 1 : 0;
  return { at: new Date(at).toISOString(), next: Number.isFinite(next) ? next : null };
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
        presets = resolveSnoozePresets(date, settings ? { presets: settings } : {}, resolve);
        bySettings.set(settings, presets);
      }
      return [environmentId, presets];
    }),
  );
}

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

export interface ThreadListItem extends SharedThreadListItem {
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
  /** Takes the place of the row's time: a label, or what was left until `countdownAt`. */
  readonly countdown?: string | null;
  /** The deadline `countdown` counts to. The row keeps the count current on its own. */
  readonly countdownAt?: string | undefined;
}

/**
 * A mounted row's time labels right now. The list is not rebuilt as minutes pass, so its rows
 * read the clock themselves. `showsWake` is off where a heading shows one wake time for its rows.
 */
export function threadListRowLabels(
  row: Pick<ThreadListItem, "thread" | "variant" | "snoozed" | "wokeAt" | "countdownAt">,
  options: { readonly now: string; readonly showsWake: boolean },
  resolve: MessageResolver,
): { readonly timeLabel: string; readonly snoozeWakeLabelText: string | undefined } {
  const countdown = focusCountdown(row.countdownAt ?? null, options.now, resolve)?.text;
  if (countdown !== undefined)
    return { timeLabel: countdown, snoozeWakeLabelText: options.showsWake ? countdown : undefined };
  const [built] = buildSharedRows<PendingNewTask>({
    items: [{ ...row, pinned: false, isLast: true }],
    pendingTasks: [],
    ...(options.showsWake ? { snoozeLabelNow: threadListMinute(options.now) } : {}),
    resolve,
  });
  return built?.type === "list-thread"
    ? { timeLabel: built.timeLabel, snoozeWakeLabelText: built.snoozeWakeLabelText }
    : { timeLabel: "", snoozeWakeLabelText: undefined };
}

/**
 * A review's overview, or the reason a chat waits. A reason is too long for a row's time slot.
 * It is part of the row, so the card that asks for a decision is the card that holds it.
 */
export interface ThreadListFocusFooter {
  readonly kind: "brief" | "waitingOn";
  readonly row: FocusThreadRow;
}

/** Rows are rebuilt on every board update, so compare what the footer shows, not the row object. */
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
  readonly shelf: "lineup" | "queue";
  /** The linked task is finished. In the lineup the row waits to be unlocked. */
  readonly taskDone: boolean;
  /** The user locked this member in, so finishing its chat has to release the slot too. */
  readonly locked: boolean;
}

function factoryRowStatesEqual(a: FactoryRowState | undefined, b: FactoryRowState | undefined) {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.shelf === b.shelf &&
      a.taskDone === b.taskDone &&
      a.locked === b.locked)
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

export interface ThreadListLayout extends SharedThreadListLayout {
  readonly focus?:
    | { view: FocusView; expanded: FocusExpansion; history: FactoryHistoryExpansion }
    | undefined;
  readonly items: ThreadListItem[];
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
    | "elsewhere"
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
        sharedRowsAreEqual(previous, item) &&
        previous.item.receded === item.item.receded &&
        (previous.item.focusWaiting === true) === (item.item.focusWaiting === true) &&
        previous.item.taskPriority === item.item.taskPriority &&
        previous.item.focusBadgeKind === item.item.focusBadgeKind &&
        previous.item.lineupState === item.item.lineupState &&
        previous.item.rosterKey === item.item.rosterKey &&
        previous.item.rosterAction === item.item.rosterAction &&
        previous.item.countdownAt === item.item.countdownAt &&
        factoryRowStatesEqual(previous.item.factory, item.item.factory) &&
        focusFootersEqual(previous.item.focusFooter, item.item.focusFooter)
      );
    default:
      return (
        previous.type !== "list-focus" &&
        previous.type !== "list-personal" &&
        sharedRowsAreEqual(previous, item)
      );
  }
}

export function buildThreadListRowItems(
  input: Parameters<typeof buildSharedRows<PendingNewTask>>[0] & {
    readonly focus?: ThreadListLayout["focus"];
    readonly personal?: PersonalTaskSection;
    readonly items: ReadonlyArray<ThreadListItem>;
    /** Threads the list leaves out past its window, offered by a "Show more" row. */
    readonly hiddenCount?: number | undefined;
  },
): ThreadListRowItem[] {
  if (!input.focus) {
    const rows = withActiveMoreRow(buildSharedRows(input), input.hiddenCount);
    return [...personalTaskListItems(input.personal), ...rows];
  }
  const threadItems = buildSharedRows({ ...input, pendingTasks: [] });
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
    result.push(row(lane));
    for (const entry of visibleFocusRows(view, lane, expanded)) {
      // Thread items were built from the thread rows alone, so a task never takes one.
      if (entry.kind === "task") {
        result.push({ ...row("task"), key: "focus-" + focusRowKey(entry), task: entry });
        continue;
      }
      const item = threadItems[index++];
      if (item?.type === "list-thread") {
        const thread: ThreadListItem = item.item;
        result.push({
          ...item,
          showTrailingDivider: false,
          timeLabel: thread.countdown ?? item.timeLabel,
          snoozeWakeLabelText:
            item.snoozeWakeLabelText === undefined
              ? undefined
              : (thread.countdown ?? item.snoozeWakeLabelText),
        });
      }
    }
    if (lane === "now" && expanded.now && view.shelves.now.status !== "loading")
      for (let slot = 0; slot < view.roster.emptySlots; slot++)
        result.push({ ...row("emptySlot"), key: "focus-empty-slot-" + slot });
  }
  if (!view.empty) result.push(row("elsewhere"));
  if (view.signIn.length || view.retry.length) result.push(row("actions"));
  // The two history shelves always close the list. Each draws its own rows when opened.
  result.push(row("lineupHistory"), row("factoryLogs"));
  return result;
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

/** The shelves listed here, top to bottom. Queued work is the Factory's to order, so it is one line. */
const factoryLanes = ["now"] as const satisfies readonly FocusLane[];

export function buildThreadListItems(
  input: Parameters<typeof buildSharedItems>[0] & {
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
    readonly scopedProjects?: readonly FocusScopedProject[] | null;
  },
): ThreadListLayout {
  if (!input.focus || foldSearchQuery(input.searchQuery).length > 0) return buildSharedItems(input);
  const now = input.now;
  const scopedProjectKeys = input.projectRefs
    ? new Set(input.projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`))
    : null;

  const partition = partitionThreadList({ ...input, scopedProjectKeys });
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
        const focusWaiting = Boolean(focusWaitingReason(row));
        const taskDone = row.taskCompleted === true;
        const countdown =
          taskDone || row.badgeKind ? null : focusCountdown(deadlineAt, now, input.resolve);
        const focusFooter: ThreadListFocusFooter | undefined =
          row.badgeKind === "review"
            ? { kind: "brief", row }
            : focusWaiting
              ? { kind: "waitingOn", row }
              : undefined;
        return {
          thread,
          variant: "card",
          snoozed: snoozed.has(thread),
          // Pins and High Priority order the Chats list. The Factory orders by lineup.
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
          rosterAction: row.inRoster ? (taskDone ? "unlock" : "remove") : open ? "add" : undefined,
          factory: {
            shelf: row.inRoster ? "lineup" : "queue",
            taskDone,
            locked: row.inRoster,
          },
          focusFooter,
          countdown: taskDone
            ? null
            : (countdown?.text ?? (focusWaiting ? null : focusRowLabel(row, input.resolve))),
          countdownAt: countdown && deadlineAt ? deadlineAt : undefined,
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
