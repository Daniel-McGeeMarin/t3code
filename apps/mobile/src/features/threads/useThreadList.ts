import { foldSearchText } from "@t3tools/shared/path";
import {
  buildBoringProjectFolderScopes,
  resolveProjectFolderNewThreadProject,
  toProjectFolderGroups,
  type HomeProjectScope,
} from "@t3tools/client-runtime/state/home-project-scopes";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  ACTIVE_THREADS_INITIAL_COUNT,
  ACTIVE_THREADS_PAGE_COUNT,
} from "@t3tools/client-runtime/state/active-row-window";
import { arrayElementsEqual, parseThreadKey } from "@t3tools/client-runtime/state/entities";
import {
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
  THREAD_SEARCH_RESULTS_PAGE_COUNT,
  getThreadListOrderedSection,
  resolveOlderSettledScopes,
  threadListInboxReturns,
  threadListLayoutTime,
  threadListMinute,
  type ThreadListItem,
  type ThreadListMessageMatches,
  type ThreadListProjectFolders,
} from "@t3tools/client-runtime/state/thread-list";
import {
  selectChatThreads,
  selectPersonalTasks,
  type FocusServer,
} from "@t3tools/client-runtime/state/focus";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FactoryManagerThreadSetting, SnoozePresetSetting } from "@t3tools/contracts/settings";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { useLocale, useMessages } from "gt-react-native";
import { useMemo, useState, useSyncExternalStore } from "react";

import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../../state/olderSettledShelf";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import {
  buildThreadListItems,
  buildThreadListRowItems,
  resolveThreadListSnoozePresetsByEnvironment,
  threadListFocusClock,
} from "./threadList";
import { computeThreadMoveAvailability } from "./threadOrder";
import { factoryTasksAtom } from "./useFactoryManager";

// Called while a list is built, which a render may do at any time.
const currentMinute = () => threadListMinute(new Date().toISOString());

const noFactoryChats: ReadonlyMap<string, unknown> = new Map();
const noFactoryTasks = Atom.make({ byThread: noFactoryChats });

/**
 * Screens' select handlers read the content-only key set; a fresh one per list rebuild gave
 * every row a new handler whenever any thread shell changed. Keyed by a string, the set keeps
 * its identity until its keys change.
 */
function useKeySet(newlineSeparatedKeys: string): ReadonlySet<string> {
  return useMemo(
    () => new Set(newlineSeparatedKeys.length === 0 ? [] : newlineSeparatedKeys.split("\n")),
    [newlineSeparatedKeys],
  );
}

export function useThreadListSnoozePresets(
  settings: ReadonlyMap<EnvironmentId, ReadonlyArray<SnoozePresetSetting> | undefined>,
  now: string,
) {
  const resolve = useMessages();
  const locale = useLocale();
  const minute = threadListMinute(now);
  const presetsByEnvironment = useMemo(
    () => resolveThreadListSnoozePresetsByEnvironment(settings, minute, resolve, locale),
    [settings, minute, resolve, locale],
  );
  return { locale, minute, presetsByEnvironment };
}

/** How many rows of each kind a list shows. Every count starts over when `resetKey` changes. */
export function useThreadListLimits(resetKey: string) {
  const first = {
    resetKey,
    settled: THREAD_LIST_SETTLED_INITIAL_COUNT,
    active: ACTIVE_THREADS_INITIAL_COUNT,
    search: THREAD_SEARCH_RESULTS_PAGE_COUNT,
  };
  const [stored, setStored] = useState(first);
  const reset = stored.resetKey !== resetKey;
  if (reset) setStored(first);
  const limits = reset ? first : stored;
  return {
    /** True on the one render that starts the counts over. */
    reset,
    settledLimit: limits.settled,
    activeLimit: limits.active,
    searchLimit: limits.search,
    showMoreSettled: () =>
      setStored((current) => ({
        ...current,
        settled: current.settled + THREAD_LIST_SETTLED_PAGE_COUNT,
      })),
    /** Grows the list the "Show more" row ends: Active, or a search's matches. */
    showMoreThreads: (searching: boolean) =>
      setStored((current) =>
        searching
          ? { ...current, search: current.search + THREAD_SEARCH_RESULTS_PAGE_COUNT }
          : { ...current, active: current.active + ACTIVE_THREADS_PAGE_COUNT },
      ),
  };
}

type LayoutInput = Parameters<typeof buildThreadListItems>[0];

/** Whether a closed shelf, a group or a folder can keep a thread listed only while it is open. */
function selectionShapesList(
  thread: LayoutInput["threads"][number],
  input: Pick<LayoutInput, "projectFolders">,
) {
  return (
    input.projectFolders != null ||
    thread.group != null ||
    thread.snoozedUntil != null ||
    thread.settledOverride === "settled"
  );
}

const EMPTY_ENVIRONMENT_IDS: ReadonlySet<EnvironmentId> = new Set();

function reorderableSectionMask(
  ordered: ReadonlyArray<LayoutInput["threads"][number]>,
  reorderableEnvironmentIds: ReadonlySet<EnvironmentId>,
): string {
  if (ordered.length < 2) return "";
  let mask = "";
  let hasReorderable = false;
  for (const thread of ordered) {
    if (reorderableEnvironmentIds.has(thread.environmentId)) {
      mask += "1";
      hasReorderable = true;
    } else {
      mask += "0";
    }
  }
  return hasReorderable ? mask : "";
}

function reorderableEnvironmentIdsForMask(
  ordered: ReadonlyArray<LayoutInput["threads"][number]>,
  mask: string,
): ReadonlySet<EnvironmentId> {
  if (mask.length === 0) return EMPTY_ENVIRONMENT_IDS;
  const ids = new Set<EnvironmentId>();
  for (let index = 0; index < ordered.length; index += 1) {
    const thread = ordered[index];
    if (thread !== undefined && mask[index] === "1") {
      ids.add(thread.environmentId);
    }
  }
  return ids;
}

function visibleReorderSupportMask(
  items: ReadonlyArray<ThreadListItem>,
  pinReorderEnvironmentIds: ReadonlySet<EnvironmentId>,
  activeReorderEnvironmentIds: ReadonlySet<EnvironmentId>,
  workingShelfEnabled: boolean,
): string {
  let mask = "";
  let hasReorderable = false;
  for (const item of items) {
    const supported =
      !item.snoozed &&
      (item.pinned
        ? pinReorderEnvironmentIds.has(item.thread.environmentId)
        : !workingShelfEnabled && activeReorderEnvironmentIds.has(item.thread.environmentId));
    if (supported) {
      mask += "1";
      hasReorderable = true;
    } else {
      mask += "0";
    }
  }
  return hasReorderable ? mask : "";
}

function visibleReorderEnvironmentIdsForMask(
  items: ReadonlyArray<ThreadListItem>,
  mask: string,
): {
  readonly pinReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly activeReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
} {
  if (mask.length === 0) {
    return {
      pinReorderEnvironmentIds: EMPTY_ENVIRONMENT_IDS,
      activeReorderEnvironmentIds: EMPTY_ENVIRONMENT_IDS,
    };
  }
  const pinReorderEnvironmentIds = new Set<EnvironmentId>();
  const activeReorderEnvironmentIds = new Set<EnvironmentId>();
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item === undefined || mask[index] !== "1") continue;
    if (item.pinned) {
      pinReorderEnvironmentIds.add(item.thread.environmentId);
    } else {
      activeReorderEnvironmentIds.add(item.thread.environmentId);
    }
  }
  return { pinReorderEnvironmentIds, activeReorderEnvironmentIds };
}

/**
 * The React Compiler drops unread dependencies, so pass the expired-grace version through
 * this call to keep inbox updates tied to its subscription.
 */
function observeInbox(
  threads: Parameters<typeof threadListInboxReturns.observe>[0],
  _expiredGraceVersion: number,
) {
  return threadListInboxReturns.observe(threads);
}

/**
 * Shelf callbacks prevent compiler caching across the whole derivation, so each stage keeps
 * its own memo boundary to preserve the list's identity during unrelated navigation renders.
 */
export function useThreadList(input: {
  readonly focus?: LayoutInput["focus"];
  /** Set on the Chats tab: Factory threads leave the list and ready personal tasks join it. */
  readonly chats?:
    | {
        readonly servers: readonly FocusServer[];
        readonly tasksExpanded: boolean;
        readonly allTasksShown: boolean;
        /** The chat in the Factory Manager slot. It is listed there, so it leaves this list. */
        readonly factoryManagerThread?: FactoryManagerThreadSetting | null | undefined;
      }
    | undefined;
  readonly threads: LayoutInput["threads"];
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly environmentId: EnvironmentId | null;
  readonly projectRefs: LayoutInput["projectRefs"];
  readonly scopedProjects?: LayoutInput["scopedProjects"];
  readonly searchQuery: string;
  /** Threads that match the search by content, keyed like `threadSearchMatchKey`. */
  readonly searchMatches: ThreadListMessageMatches;
  readonly projectTitleByKey?: LayoutInput["projectTitleByKey"];
  readonly environmentLabelById?: LayoutInput["environmentLabelById"];
  readonly settlementEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly pinReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly activeReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly queuedThreadKeys: ReadonlySet<string>;
  readonly highPriorityThreadKeys?: ReadonlySet<string>;
  readonly settledLimit: number;
  /** Rows Active lists before its "Show more" row. Unset lists them all. */
  readonly activeLimit?: number;
  /** The best matches a search lists before its "Show more" row. Unset lists them all. */
  readonly searchLimit?: number;
  /** Rings by `threadKey`. A ringing chat stays listed past the Active window. */
  readonly rings?: ReadonlyMap<string, unknown>;
  readonly now: string;
  readonly pendingOrder: LayoutInput["pendingOrder"];
  readonly shelfPreferencesLoaded: boolean;
  readonly toggledGroupKeys?: ReadonlySet<string>;
  readonly workingShelfEnabled: boolean;
  readonly workingShelfExpanded: boolean;
  readonly projectFolders?: ThreadListProjectFolders | null;
  readonly snoozedShelfExpanded: boolean;
  readonly settledShelfExpanded: boolean;
  readonly selectedThreadKey: string | null;
}) {
  // Rows hold resolved text, so two builds of an unchanged row compare equal; a language switch rebuilds them.
  const messages = useMessages();
  const { workingShelfEnabled, projectFolders = null } = input;
  const chatServers = input.chats?.servers;
  // The setting is a new object on every settings update, so the memo keys on its ids.
  const managerEnvironmentId = input.chats?.factoryManagerThread?.environmentId ?? null;
  const managerThreadId = input.chats?.factoryManagerThread?.threadId ?? null;
  // The board links only a task's latest chat. Its earlier ones are known through its turns.
  const factoryChats = useAtomValue<{ readonly byThread: ReadonlyMap<string, unknown> }>(
    chatServers ? factoryTasksAtom : noFactoryTasks,
  ).byThread;
  const filteredThreads = useMemo(
    () =>
      chatServers
        ? selectChatThreads(
            input.threads,
            chatServers,
            managerEnvironmentId !== null && managerThreadId !== null
              ? { environmentId: managerEnvironmentId, threadId: managerThreadId }
              : null,
          ).filter((thread) => !factoryChats.has(scopedThreadKey(thread.environmentId, thread.id)))
        : input.threads,
    [input.threads, chatServers, managerEnvironmentId, managerThreadId, factoryChats],
  );
  const [retainedThreads, setRetainedThreads] = useState(filteredThreads);
  const threads = arrayElementsEqual(retainedThreads, filteredThreads)
    ? retainedThreads
    : filteredThreads;
  if (threads !== retainedThreads) {
    setRetainedThreads(threads);
  }
  const personalTasks = useMemo(
    () =>
      chatServers
        ? selectPersonalTasks({ servers: chatServers, environmentId: input.environmentId })
        : [],
    [chatServers, input.environmentId],
  );
  const tasksExpanded = input.chats?.tasksExpanded === true;
  const allTasksShown = input.chats?.allTasksShown === true;
  const inFocus = input.focus !== undefined;
  const activeReorderDisabled = workingShelfEnabled || projectFolders !== null || inFocus;
  const layoutTime = useMemo(
    () => threadListLayoutTime({ threads, now: input.now, searchQuery: input.searchQuery }),
    [threads, input.now, input.searchQuery],
  );
  // A thread can stop working when the threads change, or when its exit grace expires.
  const inboxVersion = useSyncExternalStore(
    threadListInboxReturns.subscribe,
    threadListInboxReturns.getSnapshot,
  );
  const inbox = useMemo(
    () =>
      observeInbox(workingShelfEnabled && projectFolders === null ? threads : null, inboxVersion),
    [threads, workingShelfEnabled, projectFolders, inboxVersion],
  );
  // Section order does not depend on reorder permissions, so host readiness updates skip re-sorting.
  const orderedReorderSections = useMemo(
    () => ({
      // The Factory lists by lineup, so its rows never move.
      pinned: inFocus
        ? []
        : getThreadListOrderedSection({
            threads,
            section: "pinned",
            pendingOrder: input.pendingOrder,
            now: layoutTime,
            queuedThreadKeys: input.queuedThreadKeys,
          }),
      active: activeReorderDisabled
        ? []
        : getThreadListOrderedSection({
            threads,
            section: "active",
            pendingOrder: input.pendingOrder,
            now: layoutTime,
            queuedThreadKeys: input.queuedThreadKeys,
          }),
    }),
    [
      threads,
      input.pendingOrder,
      layoutTime,
      input.queuedThreadKeys,
      activeReorderDisabled,
      inFocus,
    ],
  );
  const pinnedReorderMask =
    input.pendingOrder != null
      ? ""
      : reorderableSectionMask(orderedReorderSections.pinned, input.pinReorderEnvironmentIds);
  const activeReorderMask =
    input.pendingOrder != null || activeReorderDisabled
      ? ""
      : reorderableSectionMask(orderedReorderSections.active, input.activeReorderEnvironmentIds);
  // Compute move availability per section; per-row planning is quadratic.
  const moveAvailability = useMemo(() => {
    const sectionAvailability = (
      section: "pinned" | "active",
      ordered: ReadonlyArray<LayoutInput["threads"][number]>,
      reorderMask: string,
    ) =>
      ordered.length === 0
        ? []
        : computeThreadMoveAvailability({
            allThreads: threads,
            section,
            pendingOrder: input.pendingOrder,
            reorderableEnvironmentIds: reorderableEnvironmentIdsForMask(ordered, reorderMask),
            ordered,
          });
    return new Map([
      ...sectionAvailability("pinned", orderedReorderSections.pinned, pinnedReorderMask),
      ...(activeReorderDisabled
        ? []
        : sectionAvailability("active", orderedReorderSections.active, activeReorderMask)),
    ]);
  }, [
    threads,
    input.pendingOrder,
    orderedReorderSections,
    pinnedReorderMask,
    activeReorderMask,
    activeReorderDisabled,
  ]);
  // Older settled threads load in pages; the shelf lists them only as far as they are loaded.
  const scopes = useMemo(
    () =>
      resolveOlderSettledScopes({
        environmentIds:
          input.environmentId === null
            ? [...input.settlementEnvironmentIds]
            : [input.environmentId],
        projectRefs: input.projectRefs,
      }),
    [input.environmentId, input.projectRefs, input.settlementEnvironmentIds],
  );
  const olderSettledShelf = useOlderSettledShelf({
    scopes,
    expanded: input.settledShelfExpanded,
    // A search lists only matches, so the shelf would page forever; loaded pages stay.
    visibleCount: input.focus || input.searchQuery.trim() ? 0 : input.settledLimit,
  });
  const { isListed, unloadedCount } = olderSettledShelf;
  const unloadedSettledCount = useMemo(
    () =>
      inFocus
        ? 0
        : unloadedCount(
            threads.filter(
              (thread) =>
                thread.archivedAt === null &&
                scopes.some(
                  (scope) =>
                    scope.environmentId === thread.environmentId &&
                    (scope.projectIds === null || scope.projectIds.includes(thread.projectId)),
                ),
            ),
          ),
    [inFocus, threads, scopes, unloadedCount],
  );
  const focusThreads = input.focus?.allThreads;
  // Both clocks hold still between the moments that change the list, so a minute rebuilds nothing.
  const partitionAt = useMemo(
    () =>
      inFocus
        ? threadListFocusClock(
            focusThreads ? [threads, focusThreads] : [threads],
            Date.parse(input.now),
          ).at
        : layoutTime,
    [inFocus, threads, focusThreads, input.now, layoutTime],
  );
  const ringingKeys = useKeySet(
    [...(input.rings?.keys() ?? [])]
      .map((key) => {
        const ref = parseThreadKey(key);
        return scopedThreadKey(ref.environmentId, ref.threadId);
      })
      .sort()
      .join("\n"),
  );
  const layoutInput = useMemo(
    (): LayoutInput => ({
      resolve: messages,
      focus: input.focus,
      pendingOrder: input.pendingOrder,
      threads: threads.filter((thread) => thread.archivedAt === null),
      environmentId: input.environmentId,
      projectRefs: input.projectRefs,
      scopedProjects: input.scopedProjects,
      searchQuery: input.searchQuery,
      messageMatches: input.searchMatches,
      ...(input.projectTitleByKey === undefined
        ? {}
        : { projectTitleByKey: input.projectTitleByKey }),
      ...(input.environmentLabelById === undefined
        ? {}
        : { environmentLabelById: input.environmentLabelById }),
      queuedThreadKeys: input.queuedThreadKeys,
      highPriorityThreadKeys: input.highPriorityThreadKeys,
      settledLimit: input.settledLimit,
      activeLimit: input.activeLimit,
      maxSearchResults: input.searchLimit,
      keepActiveThreadKeys: ringingKeys,
      now: partitionAt,
      workingShelfEnabled,
      workingShelfExpanded: input.workingShelfExpanded,
      projectFolders,
      inboxReturnAt: inbox.returnedAt,
      isWorking: inbox.isWorking,
      snoozedShelfExpanded: input.snoozedShelfExpanded,
      settledShelfExpanded: input.settledShelfExpanded,
      toggledGroupKeys: input.toggledGroupKeys,
      isListedSettled: isListed,
      unloadedSettledCount,
    }),
    [
      input.pendingOrder,
      input.focus,
      messages,
      threads,
      input.environmentId,
      input.projectRefs,
      input.scopedProjects,
      input.searchQuery,
      input.searchMatches,
      input.projectTitleByKey,
      input.environmentLabelById,
      input.queuedThreadKeys,
      input.highPriorityThreadKeys,
      input.settledLimit,
      input.activeLimit,
      input.searchLimit,
      ringingKeys,
      partitionAt,
      workingShelfEnabled,
      input.workingShelfExpanded,
      projectFolders,
      inbox.returnedAt,
      inbox.isWorking,
      input.snoozedShelfExpanded,
      input.settledShelfExpanded,
      input.toggledGroupKeys,
      isListed,
      unloadedSettledCount,
    ],
  );
  const selectedThreadKey =
    inFocus || input.searchQuery.trim() !== "" ? null : input.selectedThreadKey;
  const selectedThread = useMemo(
    () =>
      selectedThreadKey === null
        ? undefined
        : threads.find(
            (thread) => scopedThreadKey(thread.environmentId, thread.id) === selectedThreadKey,
          ),
    [threads, selectedThreadKey],
  );
  const shapesList = selectedThread !== undefined && selectionShapesList(selectedThread, input);
  // Opening an ordinary listed chat changes no row's place, so it reuses the list built without it.
  const unselectedLayout = useMemo(
    () => (shapesList ? null : buildThreadListItems(layoutInput)),
    [shapesList, layoutInput],
  );
  const missingSelectedKey =
    selectedThread === undefined ||
    unselectedLayout?.items.some(
      ({ thread }) =>
        thread.id === selectedThread.id && thread.environmentId === selectedThread.environmentId,
    )
      ? null
      : selectedThreadKey;
  const layout = useMemo(
    () =>
      unselectedLayout !== null && missingSelectedKey === null
        ? unselectedLayout
        : buildThreadListItems({ ...layoutInput, selectedThreadKey: missingSelectedKey }),
    [unselectedLayout, layoutInput, missingSelectedKey],
  );
  const olderSettledFailed = useOlderSettledShelfGrowth(
    olderSettledShelf,
    layout.listedSettledThreads,
    {
      maxPagesPerEnvironment: chatServers
        ? Math.ceil(input.settledLimit / THREAD_LIST_SETTLED_PAGE_COUNT) + 4
        : undefined,
    },
  );
  const contentOnlyThreadKeys = useKeySet([...layout.contentOnlyThreadKeys].sort().join("\n"));
  const pendingTasks = useMemo(() => {
    const scopedProjectKeys =
      input.projectRefs == null
        ? null
        : new Set(
            input.projectRefs.map((ref) => scopedProjectKey(ref.environmentId, ref.projectId)),
          );
    const searchQuery = foldSearchText(input.searchQuery.trim());
    return input.pendingTasks.filter(
      (pendingTask) =>
        (input.environmentId === null || pendingTask.environmentId === input.environmentId) &&
        (scopedProjectKeys === null ||
          scopedProjectKeys.has(
            scopedProjectKey(pendingTask.environmentId, pendingTask.projectId),
          )) &&
        (searchQuery.length === 0 || foldSearchText(pendingTask.title).includes(searchQuery)),
    );
  }, [input.projectRefs, input.searchQuery, input.pendingTasks, input.environmentId]);
  const visibleReorderMask = visibleReorderSupportMask(
    layout.items,
    input.pinReorderEnvironmentIds,
    input.activeReorderEnvironmentIds,
    activeReorderDisabled,
  );
  const items = useMemo(() => {
    const visibleReorderEnvironmentIds = visibleReorderEnvironmentIdsForMask(
      layout.items,
      visibleReorderMask,
    );
    return buildThreadListRowItems({
      focus: layout.focus,
      personal: { tasks: personalTasks, expanded: tasksExpanded, allShown: allTasksShown },
      items: layout.items,
      pendingTasks,
      projectFolders: layout.projectFolders,
      workingCount: layout.workingCount,
      workingShelfExpanded: input.workingShelfExpanded,
      workingShelfHeaderIndex: layout.workingShelfHeaderIndex,
      snoozedCount: layout.snoozedCount,
      snoozedShelfExpanded: input.snoozedShelfExpanded,
      snoozedShelfHeaderIndex: layout.snoozedShelfHeaderIndex,
      settledCount: layout.settledCount,
      settledShelfExpanded: input.settledShelfExpanded,
      settledShelfHeaderIndex: layout.settledShelfHeaderIndex,
      hiddenCount: layout.hiddenActiveCount || layout.hiddenSearchCount,
      // Only a row's first label. Mounted rows follow the minute on their own.
      snoozeLabelNow: currentMinute(),
      pinReorderEnvironmentIds: visibleReorderEnvironmentIds.pinReorderEnvironmentIds,
      activeReorderEnvironmentIds: visibleReorderEnvironmentIds.activeReorderEnvironmentIds,
      workingShelfEnabled: activeReorderDisabled,
      queuedThreadKeys: input.queuedThreadKeys,
      moveAvailability,
      shelfPreferencesLoading: !input.shelfPreferencesLoaded,
      groupHeadings: layout.groupHeadings,
      resolve: messages,
    });
  }, [
    layout,
    personalTasks,
    tasksExpanded,
    allTasksShown,
    pendingTasks,
    input.workingShelfExpanded,
    input.snoozedShelfExpanded,
    input.settledShelfExpanded,
    visibleReorderMask,
    activeReorderDisabled,
    input.queuedThreadKeys,
    moveAvailability,
    input.shelfPreferencesLoaded,
    messages,
  ]);
  return { layout, items, contentOnlyThreadKeys, olderSettledShelf, olderSettledFailed };
}

const EMPTY_PROJECT_SCOPES: ReadonlyMap<string, HomeProjectScope> = new Map();

export function useThreadListProjectFolders(input: {
  readonly enabled: boolean;
  readonly projectScopes: ReadonlyArray<HomeProjectScope>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly filterScope: HomeProjectScope | null;
  readonly collapsedKeys: ReadonlySet<string>;
  readonly selectedThreadKey: string | null;
}) {
  const { enabled, projectScopes, threads, filterScope, collapsedKeys, selectedThreadKey } = input;
  const [showAllKeys, setShowAllKeys] = useState<ReadonlySet<string>>(() => new Set());
  const scopeByKey = useMemo(() => {
    if (!enabled) return EMPTY_PROJECT_SCOPES;
    const scopes = filterScope !== null ? [filterScope] : projectScopes;
    return new Map(scopes.map((scope) => [scope.key, scope] as const));
  }, [enabled, projectScopes, filterScope]);
  const projectFolders = useMemo((): ThreadListProjectFolders | null => {
    if (!enabled) return null;
    const scopes = buildBoringProjectFolderScopes({ projectScopes, threads, filterScope });
    return {
      groups: toProjectFolderGroups(scopes, filterScope !== null),
      collapsedKeys,
      showAllKeys,
    };
  }, [enabled, projectScopes, threads, filterScope, collapsedKeys, showAllKeys]);
  const selectedThread =
    selectedThreadKey === null
      ? undefined
      : threads.find((t) => scopedThreadKey(t.environmentId, t.id) === selectedThreadKey);
  const preferredProjectRef = selectedThread
    ? { environmentId: selectedThread.environmentId, projectId: selectedThread.projectId }
    : null;
  const toggleShowAll = (folderKey: string) =>
    setShowAllKeys((current) => {
      const next = new Set(current);
      if (!next.delete(folderKey)) next.add(folderKey);
      return next;
    });
  return {
    projectFolders,
    scopeByKey,
    preferredProjectKey: preferredProjectRef
      ? scopedProjectKey(preferredProjectRef.environmentId, preferredProjectRef.projectId)
      : null,
    toggleShowAll,
    resolveNewThreadProject: (
      scope: HomeProjectScope,
      canOperate: (environmentId: EnvironmentId) => boolean,
    ): EnvironmentProject | undefined =>
      resolveProjectFolderNewThreadProject({ scope, preferredProjectRef, canOperate }),
  };
}
