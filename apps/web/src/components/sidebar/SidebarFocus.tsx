import {
  pointerWithin,
  useDraggable,
  useDroppable,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core";
import { arrayMove } from "@dnd-kit/sortable";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  CircleDashedIcon,
  ChevronDownIcon,
  Clock3Icon,
  ListChecksIcon,
  CheckIcon,
  PlusIcon,
  PinIcon,
  ShieldAlertIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { taskRing } from "@t3tools/client-runtime/state/factory-board";
import { environmentThreadShells } from "../../state/threads";
import { FactoryManagerSlot, type FactoryManagerSlotActions } from "./FactoryManagerSlot";
import { FocusBadgePill } from "./FocusBadgePill";
import {
  FactoryLogsShelf,
  LineupHistoryShelf,
  sidebarActionStyle as actionStyle,
  useOpenGraphNode,
} from "./FactoryHistoryShelves";
import type { FactoryTaskDraftTarget } from "../../hooks/useOpenFactoryTaskDraft";
import { TaskMarkdown } from "../graph/TaskMarkdown";
import { TaskPriorityPill } from "../graph/TaskPriorityPill";
import { openTaskGraph, toggleTaskGraph } from "../graph/navigation";
import { isThreadRoutePathname } from "../../threadRoutes";
import { useSidebar } from "../ui/sidebar";
import { Link, useLocation, useRouter } from "@tanstack/react-router";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  focusBadgeLabel,
  focusLanes,
  focusRowKey,
  focusRowLabel,
  focusWaitingReason,
  focusShelfStatus,
  isFocusThreadRow,
  PERSONAL_TASK_PREVIEW_COUNT,
  rosterHasOpenSlot,
  selectFocus,
  selectPersonalTasks,
  supportsFocus,
  taskPriorityTag,
  visibleFocusRows,
  defaultFocusExpansion,
  type FocusLane,
  type FocusLineupHistoryRow,
  type FocusRow,
  type FocusScopedProject,
  type FocusTaskRow,
  type FocusThreadRow,
} from "@t3tools/client-runtime/state/focus";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { selectCustomerWatch } from "@t3tools/client-runtime/state/war-room";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { workflowOneLine } from "@t3tools/client-runtime/workflows";
import { T, useGT, useMessages } from "gt-react";
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";

import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { factoryManagerThreadMountAtom } from "../../hooks/useFactoryManager";
import {
  factoryRosterLabels,
  factoryTasksAtom,
  type FactoryTaskEntry,
  queuePinLabel,
  useFactoryRosterSettings,
} from "../../hooks/useFactoryRoster";
import {
  setSidebarFocus,
  toggleSidebarFocus,
  useFocusPreference,
} from "../../hooks/useFocusPreference";
import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { registerCommands } from "../../shortcuts/dispatcher";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { useAtomCommand } from "../../state/use-atom-command";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { shortcutLabelForCommand } from "../../keybindings";
import { toggleWarRoom, WAR_ROOM_PATH } from "../watch/navigation";
import { TurnPillBar, currentTurnChat, factoryTaskSearch } from "../watch/TurnPillBar";
import { JumpHintBadge } from "./SidebarThreadRow";
import { RosterStepper } from "./RosterStepper";

function useGraphAction() {
  const gt = useGT();
  const command = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  return async (input: Parameters<typeof command>[0]) => {
    const result = await command(input);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Couldn’t confirm the task update`,
        description: isFocusRequestError(failure)
          ? failure.message
          : gt`Refresh Factory and try again.`,
      });
    }
    return result;
  };
}

export function useSidebarFocus(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly allThreads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly projects?: readonly FocusScopedProject[] | null;
  readonly highPriorityThreadKeys: ReadonlySet<string>;
  readonly now: string;
  readonly searching: boolean;
}) {
  const servers = useAtomValue(focusEnvironment.servers);
  const preferredEnvironmentId = useAtomValue(defaultGraphEnvironmentAtom);
  const router = useRouter();
  const page = useLocation({
    select: ({ pathname }) =>
      pathname === "/graph" ? "graph" : pathname === WAR_ROOM_PATH ? "warRoom" : null,
  });
  const graph = page === "graph";
  const warRoom = page === "warRoom";
  const { isMobile, setOpenMobile } = useSidebar();
  const [selected, setSelected] = useFocusPreference();
  const available = supportsFocus(servers);
  const active = available && selected && !input.searching;
  // Keep Factory rows mounted whenever Focus is available so switching Lineup and Chat never refetches.
  useAtomMount(available ? focusEnvironment.mountRows : focusEnvironment.inactive);
  useAtomMount(available ? factoryManagerThreadMountAtom : focusEnvironment.inactive);
  const graphAction = useGraphAction();
  const [expanded, setExpanded] = useState(defaultFocusExpansion);
  // Both history shelves start closed, and stay as left across Lineup and Chat.
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [logsExpanded, setLogsExpanded] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the command exists only on a sidebar connected to a supporting server
  useEffect(() => {
    if (!available) return;
    // Lineup and Chat are sidebar views. Choosing one leaves a full page first.
    const leavePage = () => {
      if (graph) void toggleTaskGraph(router);
      else if (warRoom) void toggleWarRoom(router);
    };
    return registerCommands({
      "sidebar.focus": (event) => {
        event.preventDefault();
        if (event.repeat) return;
        toggleSidebarFocus();
        leavePage();
      },
      "sidebar.factory": (event) => {
        event.preventDefault();
        if (event.repeat) return;
        setSidebarFocus(true);
        leavePage();
      },
      "sidebar.chats": (event) => {
        event.preventDefault();
        if (event.repeat) return;
        setSidebarFocus(false);
        leavePage();
      },
      "graph.toggle": (event) => {
        event.preventDefault();
        if (event.repeat) return;
        if (isMobile) setOpenMobile(false);
        void toggleTaskGraph(router);
      },
      "warRoom.toggle": (event) => {
        event.preventDefault();
        if (event.repeat) return;
        if (isMobile) setOpenMobile(false);
        void toggleWarRoom(router);
      },
    });
  }, [available, graph, warRoom, isMobile, router, setOpenMobile]);
  const lineup = useFactoryRosterSettings();
  const { byId } = useAtomValue(factoryTasksAtom);
  const lineupTask = (row: FocusRow) => {
    if (!row.inRoster || !row.rosterKey.startsWith("node:")) return;
    const entry = byId.get(row.rosterKey.slice("node:".length));
    if (!entry) return;
    const { task } = entry;
    if (task.turns?.length || task.activeAgent) return entry;
    if (
      row.kind === "thread" &&
      (!task.state || task.state === "running" || task.state === "waiting_human")
    )
      return {
        ...entry,
        task: { ...task, threadId: row.thread.id, environmentId: row.thread.environmentId },
      };
    return task.state ? entry : undefined;
  };
  const view = active
    ? selectFocus({ ...input, servers, preferredEnvironmentId, roster: lineup.settings })
    : null;
  // The Chats tab lists ready personal tasks and goals above its threads.
  const chats = available && !selected && !input.searching;
  const personalTasks = chats ? selectPersonalTasks({ servers, preferredEnvironmentId }) : [];
  const [tasksExpanded, setTasksExpanded] = useState(true);
  const [allTasksShown, setAllTasksShown] = useState(false);
  // Thread navigation skips tasks that have no chat yet.
  const rows = view
    ? focusLanes.flatMap((lane) =>
        visibleFocusRows(view, lane, expanded)
          .filter(isFocusThreadRow)
          .map((row) => ({ ...row, lane })),
      )
    : [];
  const incidentChatStatus = (() => {
    let working = false;
    let done = false;
    const pathname = router.state.location.pathname;
    for (const item of selectCustomerWatch(servers)) {
      const thread = item.thread
        ? input.allThreads.find(
            (candidate) =>
              candidate.environmentId === item.thread?.environmentId &&
              candidate.id === item.thread?.threadId,
          )
        : undefined;
      if (!thread) continue;
      const current = isThreadRoutePathname(pathname, {
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      const status = resolveThreadListStatus(thread);
      if (!current && (item.incident.waitingForHuman || hasUnseenCompletion(thread))) done = true;
      else if (!current && ["preparing", "working", "waiting"].includes(status)) working = true;
    }
    return done ? "done" : working ? "working" : null;
  })();
  return {
    available,
    lineupTask,
    openLineupTask: ({ task, environmentId }: FactoryTaskEntry, open: FocusActions["onOpen"]) => {
      const chat = currentTurnChat(task, environmentId);
      if (chat) return open(chat);
      if (isMobile) setOpenMobile(false);
      void openTaskGraph(router, factoryTaskSearch(environmentId, task.id));
    },
    selected,
    graph,
    warRoom,
    select: (value: string) => {
      if (value === "warRoom") {
        if (warRoom) return;
        if (isMobile) setOpenMobile(false);
        void toggleWarRoom(router);
        return;
      }
      if (value !== "graph") setSelected(value === "focus");
      if (graph !== (value === "graph")) {
        if (isMobile) setOpenMobile(false);
        void toggleTaskGraph(router);
      } else if (warRoom) void toggleWarRoom(router);
    },
    view,
    rows,
    preferredEnvironmentId,
    historyExpanded,
    toggleHistory: () => setHistoryExpanded((current) => !current),
    logsExpanded,
    toggleLogs: () => setLogsExpanded((current) => !current),
    /** Returns a task that left the lineup to it, bringing it back from Parked or Trash first. */
    readdFromHistory: (row: FocusLineupHistoryRow) =>
      lineup.readd(row.nodeId, {
        state: row.state,
        environmentId: row.factoryEnvironmentId,
        revision: row.revision,
      }),
    expanded,
    personalTasks,
    tasksExpanded,
    toggleTasks: () => setTasksExpanded((current) => !current),
    allTasksShown,
    toggleAllTasks: () => setAllTasksShown((current) => !current),
    openGraph: () => {
      if (isMobile) setOpenMobile(false);
      if (!graph) void toggleTaskGraph(router);
    },
    now: input.now,
    incidentChatStatus,
    /** A member can leave the lineup. Anything else can join while a slot is open. */
    rosterActionFor: (row: FocusRow): "add" | "remove" | undefined =>
      row.inRoster ? "remove" : view && rosterHasOpenSlot(view.roster) ? "add" : undefined,
    changeRoster: (key: string, action: "add" | "remove") =>
      action === "add" ? lineup.add(key) : lineup.remove(key),
    completeRow: (row: FocusThreadRow, fallbackSettle: (ref: ScopedThreadRef) => void) => {
      if (row.taskCompleted) {
        lineup.remove(row.rosterKey);
        return;
      }
      if (row.rosterKey.startsWith("node:")) {
        const targetEnv =
          lineupTask(row)?.environmentId ?? preferredEnvironmentId ?? row.thread.environmentId;
        const nodeId = row.rosterKey.slice("node:".length);
        void graphAction({
          environmentId: targetEnv,
          input: { environmentId: targetEnv, nodeId, action: "done" },
        }).then((result) => {
          if (result._tag === "Success") lineup.remove(row.rosterKey);
        });
        return;
      }
      fallbackSettle({ environmentId: row.thread.environmentId, threadId: row.thread.id });
      if (row.inRoster) lineup.remove(row.rosterKey);
    },
    resizeRoster: lineup.resize,
    fillRoster: () => {
      if (view) lineup.fill(view.shelves.waiting.rows);
    },
    toggleQueuePin: (row: FocusRow) => {
      if (!row.queuePinned) return lineup.pinToQueue(row.rosterKey);
      const environmentId = row.kind === "task" ? row.environmentId : row.thread.environmentId;
      void lineup.unpinFromQueue(
        row.rosterKey,
        row.queueTopAt
          ? {
              environmentId,
              ...(row.kind === "task" && typeof row.revision === "number"
                ? { expectedRevision: row.revision }
                : {}),
            }
          : undefined,
      );
    },
    dropQueueRow: (event: DragEndEvent) => {
      if (!view) return;
      const queue = view.shelves.waiting.rows;
      const source = queue.find((row) => focusRowKey(row) === event.active.id);
      const target = event.collisions?.[0]?.id ?? event.over?.id;
      if (!source || target === undefined) return;
      if (target === "lineup") {
        if (rosterHasOpenSlot(view.roster)) lineup.add(source.rosterKey);
        return;
      }
      if (target === "queue") {
        lineup.pinToQueue(source.rosterKey);
        return;
      }
      if (!source.queuePinned) return;
      const pins = queue.filter((row) => row.queuePinned);
      const from = pins.indexOf(source);
      const to = pins.findIndex((row) => focusRowKey(row) === target);
      if (to >= 0 && from !== to)
        lineup.reorderQueuePinned(arrayMove(pins, from, to).map((row) => row.rosterKey));
    },
    toggle: (lane: FocusLane | "extraBlocked") =>
      setExpanded((current) => ({ ...current, [lane]: !current[lane] })),
  };
}
type SidebarFocus = ReturnType<typeof useSidebarFocus>;

export function FocusSwitch({
  focus,
  showJumpHints = false,
  keybindings,
}: {
  focus: SidebarFocus;
  showJumpHints?: boolean;
  keybindings?: ResolvedKeybindingsConfig;
}) {
  const gt = useGT();
  // The tab carries one dot while anything burns or waits on a decision.
  const alert = useAtomValue(focusEnvironment.servers, (servers) =>
    selectCustomerWatch(servers).some(
      (item) => item.tone === "red" || item.phase === "active_fire",
    ),
  );
  if (!focus.available) return null;
  const hint = (command: "sidebar.factory" | "sidebar.chats" | "graph.toggle" | "warRoom.toggle") =>
    showJumpHints && keybindings ? shortcutLabelForCommand(keybindings, command) : null;
  const lineupHint = hint("sidebar.factory");
  const chatsHint = hint("sidebar.chats");
  const factoryHint = hint("graph.toggle");
  const warRoomHint = hint("warRoom.toggle");
  const renderTab = (label: ReactNode, badge: string | null) =>
    badge ? (
      <span className="grid place-items-center [&>*]:col-start-1 [&>*]:row-start-1">
        <span className="invisible">{label}</span>
        <JumpHintBadge label={badge} />
      </span>
    ) : (
      label
    );
  const tip = (name: string, command: "graph.toggle" | "warRoom.toggle") => {
    const shortcut = keybindings ? shortcutLabelForCommand(keybindings, command) : null;
    return shortcut ? `${name} (${shortcut})` : name;
  };
  return (
    <div className="@container/tabs mx-1 mt-1.5 mb-1" data-thread-selection-safe>
      <ToggleGroup
        className="w-full"
        size="segmented-dense"
        aria-label={gt`Thread view`}
        value={[
          focus.warRoom ? "warRoom" : focus.graph ? "graph" : focus.selected ? "focus" : "all",
        ]}
        onValueChange={(value) => {
          if (value[0]) focus.select(value[0]);
        }}
      >
        <Toggle className="flex-auto" value="focus">
          {renderTab(<T>Lineup</T>, lineupHint)}
        </Toggle>
        <Toggle className="flex-auto" value="all">
          {renderTab(<T>Chat</T>, chatsHint)}
        </Toggle>
        <SharedTooltipTrigger
          label={tip(gt`Factory`, "graph.toggle")}
          side="bottom"
          render={
            <Toggle
              className="flex-auto"
              value="graph"
              aria-label={gt`Factory`}
              data-graph-tab=""
            />
          }
        >
          {renderTab(<T>Factory</T>, factoryHint)}
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          label={tip(gt`War Room`, "warRoom.toggle")}
          side="bottom"
          render={
            <Toggle
              className="flex-auto"
              value="warRoom"
              aria-label={gt`War Room`}
              data-war-room-tab=""
            />
          }
        >
          {renderTab(
            <>
              <ShieldAlertIcon aria-hidden className="size-3.5 @[14rem]/tabs:hidden" />
              <span className="hidden @[14rem]/tabs:inline">
                <T>War Room</T>
              </span>
            </>,
            warRoomHint,
          )}
          {alert ? (
            <span
              data-war-room-alert=""
              aria-label={
                focus.incidentChatStatus === "working"
                  ? gt`Incident chat working`
                  : focus.incidentChatStatus === "done"
                    ? gt`Incident chat done`
                    : gt`An incident needs attention`
              }
              role="status"
              className={cn(
                "absolute end-0 top-0 rounded-full bg-status-critical",
                focus.incidentChatStatus
                  ? "-translate-y-1/2 px-1 text-4xs leading-tight text-white"
                  : "size-1.5",
              )}
            >
              {focus.incidentChatStatus === "working"
                ? gt`Working`
                : focus.incidentChatStatus === "done"
                  ? gt`Done`
                  : null}
            </span>
          ) : null}
        </SharedTooltipTrigger>
      </ToggleGroup>
    </div>
  );
}

function ConnectSignIn() {
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  return (
    <button className={actionStyle} onClick={openAuthPrompt}>
      <T>Sign in</T>
    </button>
  );
}

// Factory drops change roster settings only. Ignore the native chat sort targets underneath.
export const queueCollisions: CollisionDetection = (args) =>
  pointerWithin({
    ...args,
    droppableContainers: args.droppableContainers.filter(
      ({ data }) =>
        data.current?.queueTarget && (!data.current.pinned || args.active.data.current?.pinned),
    ),
  });

function QueueRow({
  row,
  focus,
  enabled,
  children,
}: {
  row: FocusRow;
  focus: SidebarFocus;
  enabled: boolean;
  children: ReactNode;
}) {
  const id = focusRowKey(row);
  const pinned = !!row.queuePinned;
  const drag = useDraggable({ id, data: { queue: true, pinned }, disabled: !enabled });
  const drop = useDroppable({
    id,
    data: { queueTarget: true, pinned },
    disabled: !enabled || !pinned,
  });
  const label = queuePinLabel(pinned);
  return (
    <li
      ref={(node) => {
        drag.setNodeRef(node);
        drop.setNodeRef(node);
      }}
      {...drag.listeners}
      data-queue-pinned={pinned}
      className={cn(
        "group/queue flex items-center rounded-md",
        drag.isDragging && "opacity-50",
        drop.isOver && !drag.isDragging && "ring-1 ring-inset ring-ring",
      )}
    >
      <SharedTooltipTrigger
        label={label}
        render={
          <button
            type="button"
            data-thread-selection-safe
            aria-label={label}
            disabled={!enabled}
            className={cn(
              "inline-flex size-6 shrink-0 touch-none items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              !pinned &&
                "opacity-0 group-focus-within/queue:opacity-100 group-hover/queue:opacity-100 pointer-coarse:opacity-100",
            )}
            onClick={() => focus.toggleQueuePin(row)}
          />
        }
      >
        <PinIcon aria-hidden className={cn("size-3.5", pinned && "fill-current")} />
      </SharedTooltipTrigger>
      <ul role="presentation" className="min-w-0 flex-1">
        {children}
      </ul>
    </li>
  );
}

export function FocusShelves({
  focus,
  renderRow,
  ...actions
}: FocusActions & {
  focus: SidebarFocus;
  renderRow: (row: FocusThreadRow, lane: FocusLane, cardFooter?: ReactNode) => ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const { view, expanded } = focus;
  const lineupDrop = useDroppable({
    id: "lineup",
    data: { queueTarget: true },
    disabled: !view || !rosterHasOpenSlot(view.roster),
  });
  const queueDrop = useDroppable({ id: "queue", data: { queueTarget: true } });
  if (!view) return null;
  const emptyState = view.empty ? (
    <li
      data-thread-selection-safe
      className="flex flex-col items-center gap-2.5 px-3 py-6 text-center text-xs text-sidebar-muted-foreground"
    >
      <p role="status" className="text-balance">
        <T>Your lineup is empty. Pick a task in Factory.</T>
      </p>
      <button
        type="button"
        className={cn(actionStyle, "gap-1.5 border border-sidebar-border")}
        onClick={focus.openGraph}
      >
        <WorkflowIcon aria-hidden className="size-3.5" />
        <T>Open Factory</T>
      </button>
    </li>
  ) : null;
  const labels = {
    blocked: gt`Blocked`,
    now: gt`Lineup`,
    waiting: gt`Queue`,
    working: gt`Bench`, // Legacy lane, hidden in the unified sidebar.
  } satisfies Record<FocusLane, string>;
  return (
    <>
      <FactoryManagerSlot
        onOpen={actions.onOpen}
        onThreadContextMenu={actions.onThreadContextMenu}
      />
      {emptyState}
      {(view.empty ? [] : focusLanes).map((lane) => {
        const shelf = view.shelves[lane];
        if (lane === "working") return null;
        if (lane === "blocked" && shelf.status === "live" && !shelf.rows.length) return null;
        const pending = shelf.status === "loading";
        const content = (
          <Fragment key={lane}>
            <li
              ref={lane === "waiting" ? queueDrop.setNodeRef : undefined}
              data-thread-selection-safe
              className={cn(
                "mx-0.5 mt-1 flex items-center gap-0.5",
                lane === "waiting" && queueDrop.isOver && "rounded-md ring-1 ring-inset ring-ring",
              )}
            >
              <div className="min-w-0 flex-1">
                <CollapsibleSectionHeader
                  data-sidebar-row={"shelf:focus-" + lane}
                  expanded={expanded[lane]}
                  tone={lane === "blocked" && shelf.rows.length > 0 ? "emphasized" : "muted"}
                  onClick={() => focus.toggle(lane)}
                  accessory={
                    pending || shelf.status === "unauthorized" ? undefined : (
                      <span className="shrink-0 font-normal tabular-nums">
                        {lane === "now" && shelf.status === "live" ? (
                          <span
                            aria-label={gt`${{ filled: view.roster.filled }} of ${{ size: view.roster.size }} lineup slots filled`}
                          >
                            {view.roster.filled}/{view.roster.size}
                          </span>
                        ) : (
                          focusShelfStatus(view, lane, m)
                        )}
                      </span>
                    )
                  }
                >
                  {labels[lane]}
                </CollapsibleSectionHeader>
              </div>
              {lane === "now" ? (
                <RosterStepper
                  className="pe-1"
                  size={view.roster.size}
                  onResize={focus.resizeRoster}
                />
              ) : null}
            </li>
            {pending ? (
              <li
                aria-hidden
                className="mx-2 flex h-10 items-center gap-2 motion-safe:animate-pulse"
              >
                <span className="size-4 rounded bg-sidebar-foreground/10" />
                <span className="h-2 w-3/5 rounded bg-sidebar-foreground/10" />
              </li>
            ) : (
              visibleFocusRows(view, lane, expanded).map((row) => {
                const entry = lane === "now" ? focus.lineupTask(row) : undefined;
                const content = entry ? (
                  <LineupTask
                    key={row.rosterKey}
                    row={row}
                    entry={entry}
                    focus={focus}
                    actions={actions}
                  />
                ) : row.kind === "task" ? (
                  <FocusTask
                    key={focusRowKey(row)}
                    row={row}
                    parent={"shelf:focus-" + lane}
                    actions={actions}
                    rosterAction={focus.rosterActionFor(row)}
                    onRosterAction={focus.changeRoster}
                  />
                ) : (
                  <Fragment key={focusRowKey(row)}>
                    {renderRow(
                      row,
                      lane,
                      row.taskCompleted ? undefined : (lane === "now" || lane === "waiting") &&
                        row.badgeKind === "review" ? (
                        <ReviewBrief row={row} actions={actions} />
                      ) : focusWaitingReason(row, lane) ? (
                        <div
                          data-waiting-on=""
                          className="line-clamp-2 text-2xs/4 text-sidebar-muted-foreground wrap-anywhere"
                          dir="auto"
                        >
                          {focusRowLabel(row, m)}
                        </div>
                      ) : undefined,
                    )}
                  </Fragment>
                );
                return lane === "waiting" ? (
                  <QueueRow
                    key={focusRowKey(row)}
                    row={row}
                    focus={focus}
                    enabled={actions.canOperate(
                      row.kind === "task" ? row.environmentId : row.thread.environmentId,
                    )}
                  >
                    {content}
                  </QueueRow>
                ) : (
                  content
                );
              })
            )}
            {lane === "now" && expanded.now && !pending
              ? Array.from({ length: view.roster.emptySlots }, (_, slot) => (
                  <li
                    key={"empty-slot-" + slot}
                    data-thread-selection-safe
                    data-roster-empty-slot=""
                    className="mx-1 flex items-center gap-1 py-0.5"
                  >
                    <button
                      type="button"
                      className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-dashed border-sidebar-border px-2 text-xs text-sidebar-muted-foreground outline-none hover:border-sidebar-foreground/30 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      aria-label={gt`Empty slot. Pick a task in Factory`}
                      onClick={focus.openGraph}
                    >
                      <PlusIcon aria-hidden className="size-3.5 shrink-0" />
                      <span className="truncate">
                        <T>Empty slot</T>
                      </span>
                    </button>
                    {view.shelves.waiting.rows.length > 0 ? (
                      <button
                        type="button"
                        className={cn(actionStyle, "text-sidebar-muted-foreground")}
                        aria-label={gt`Fill empty slots from Up next`.replace(
                          gt`Up next`,
                          labels.waiting,
                        )}
                        onClick={focus.fillRoster}
                      >
                        <T>Fill</T>
                      </button>
                    ) : null}
                  </li>
                ))
              : null}
            {lane === "blocked" && expanded.blocked && view.extraBlocked.length ? (
              <li data-thread-selection-safe>
                <button
                  type="button"
                  className={cn(actionStyle, "text-sidebar-muted-foreground")}
                  aria-expanded={!!expanded.extraBlocked}
                  onClick={() => focus.toggle("extraBlocked")}
                >
                  {expanded.extraBlocked
                    ? gt`Show fewer requests`
                    : gt`Show ${{ count: view.extraBlocked.length }} more requests`}
                </button>
              </li>
            ) : null}
          </Fragment>
        );
        if (lane !== "now") return content;
        return (
          <li
            key={lane}
            ref={lineupDrop.setNodeRef}
            className={cn(
              "list-none",
              lineupDrop.isOver && "rounded-md ring-1 ring-inset ring-ring",
            )}
          >
            <ul role="presentation" className="flex flex-col gap-px">
              {content}
            </ul>
          </li>
        );
      })}
      {view.retry.length || view.signIn.length ? (
        <li className="mx-0.5 mt-1 flex flex-wrap gap-1" data-thread-selection-safe>
          {view.signIn.length ? (
            hasCloudPublicConfig() ? (
              <ConnectSignIn />
            ) : (
              <Link to="/settings/connections" className={actionStyle}>
                <T>Sign in</T>
              </Link>
            )
          ) : null}
          {view.retry.length ? (
            <button
              type="button"
              className={actionStyle}
              onClick={() => {
                for (const id of view.retry) appAtomRegistry.refresh(focusEnvironment.board(id));
              }}
            >
              <T>Retry</T>
            </button>
          ) : null}
        </li>
      ) : null}
      <LineupHistoryShelf
        rows={view.lineupHistory}
        expanded={focus.historyExpanded}
        onToggle={focus.toggleHistory}
        onReadd={focus.readdFromHistory}
        preferredEnvironmentId={focus.preferredEnvironmentId}
        actions={actions}
      />
      {focus.preferredEnvironmentId ? (
        <FactoryLogsShelf
          key={focus.preferredEnvironmentId}
          environmentId={focus.preferredEnvironmentId}
          expanded={focus.logsExpanded}
          onToggle={focus.toggleLogs}
          actions={actions}
        />
      ) : null}
    </>
  );
}

interface FocusActions extends FactoryManagerSlotActions {
  /** Opens the chat a task just started, with the server's draft when it sent none. */
  onStartTask: (ref: ScopedThreadRef, draft?: string) => void;
  /** Opens an unstarted Factory task as a chat draft with its prompt in the composer. */
  onOpenTaskDraft: (task: FactoryTaskDraftTarget) => void;
  canOperate: (environmentId: EnvironmentId) => boolean;
  onSettle: (ref: ScopedThreadRef) => void;
  onSnooze: (ref: ScopedThreadRef) => void;
}

function LineupTask({
  row,
  entry,
  focus,
  actions,
}: {
  row: FocusRow;
  entry: FactoryTaskEntry;
  focus: SidebarFocus;
  actions: FocusActions;
}) {
  const gt = useGT();
  const { task, environmentId } = entry;
  const current = currentTurnChat(task, environmentId);
  const ringing = useAtomValue(environmentThreadShells.ringsAtom, (rings) =>
    taskRing(rings, task, environmentId),
  );
  const selected = useLocation({
    select: (location) =>
      location.pathname === "/graph"
        ? new URLSearchParams(location.searchStr).get("task") === task.id
        : !!current && isThreadRoutePathname(location.pathname, current),
  });
  const canEdit = actions.canOperate(environmentId) && !row.receded;
  const control =
    "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-sidebar-muted-foreground opacity-0 outline-none group-hover/task:opacity-100 group-focus-within/task:opacity-100 hover:bg-sidebar-foreground/8 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:opacity-100";
  return (
    <li
      data-thread-selection-safe
      data-focus-task={task.id}
      data-thread-ringing={
        ringing ?? (row.kind === "thread" ? row.thread.ring?.triggeredAt : undefined)
      }
      data-lineup-state={row.kind === "thread" && !task.state ? row.lineupState : undefined}
      className={cn(
        "group/task relative mx-0.5 rounded-md px-2 py-1.5 text-sidebar-foreground hover:bg-sidebar-row-hover",
        selected && "bg-sidebar-row-active",
        row.receded && "opacity-60",
      )}
    >
      <button
        type="button"
        data-sidebar-row={focusRowKey(row)}
        data-sidebar-parent="shelf:focus-now"
        aria-current={selected ? "page" : undefined}
        className="block w-full cursor-pointer truncate text-start text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
        onClick={() => focus.openLineupTask(entry, actions.onOpen)}
      >
        <bdi>{task.title}</bdi>
      </button>
      <div className="mt-0.5 flex min-w-0 items-center gap-1">
        <div className={cn("min-w-0", task.turns?.length && "relative")}>
          {!task.state && !task.turns?.length && row.badgeKind ? (
            <FocusBadgePill kind={row.badgeKind} inLineup />
          ) : (
            <TurnPillBar
              task={task}
              environmentId={environmentId}
              current={!task.state && !task.turns?.length ? (current ?? undefined) : undefined}
              onOpen={actions.onOpen}
            />
          )}
        </div>
        {canEdit ? (
          <div className="relative ms-auto flex shrink-0">
            {row.kind === "thread" && task.state !== "done" ? (
              <button
                type="button"
                className={control}
                aria-label={factoryRosterLabels.markDoneTooltip}
                onClick={() => focus.completeRow(row, actions.onSettle)}
              >
                <CheckIcon aria-hidden className="size-3.5" />
              </button>
            ) : null}
            <button
              type="button"
              className={control}
              data-roster-action="remove"
              aria-label={gt`Remove from lineup`}
              onClick={() => focus.changeRoster(row.rosterKey, "remove")}
            >
              <XIcon aria-hidden className="size-3.5" />
            </button>
          </div>
        ) : null}
      </div>
      {row.kind === "thread" && row.badgeKind === "review" && !row.taskCompleted ? (
        <div className="relative">
          <ReviewBrief row={row} actions={actions} />
        </div>
      ) : null}
    </li>
  );
}

type TaskActions = Pick<FocusActions, "onStartTask" | "canOperate"> &
  Partial<Pick<FocusActions, "onOpenTaskDraft">>;

/**
 * A ready task with no chat yet. A Factory task that waits on a person opens as a chat draft
 * holding its prompt, and Start launches it as is. Any other task opens in the graph. A task
 * the Factory starts by itself shows Queued and offers no Start.
 */
function FocusTask({
  row,
  parent,
  actions,
  rosterAction,
  onRosterAction,
}: {
  row: FocusTaskRow;
  /** The shelf header this row sits under, for keyboard traversal. */
  parent: string;
  actions: TaskActions;
  rosterAction?: "add" | "remove" | undefined;
  onRosterAction?: (key: string, action: "add" | "remove") => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const openGraph = useOpenGraphNode();
  const command = useGraphAction();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const { environmentId, nodeId } = row;
  const rowKey = focusRowKey(row);
  const openDraft =
    row.badgeKind === "start" && row.domain === "factory" && row.autonomy === "human"
      ? actions.onOpenTaskDraft
      : undefined;
  const start = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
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
      if (result.value.threadId)
        actions.onStartTask({ environmentId, threadId: result.value.threadId }, result.value.draft);
      // Approved, but every worker slot is busy: say so, or the click looks like it did nothing.
      else if (result.value.queued)
        toastManager.add({
          type: "info",
          title: factoryRosterLabels.queuedTitle,
          description: factoryRosterLabels.queuedDescription,
        });
    }
  };
  return (
    <li
      data-thread-selection-safe
      data-focus-task={nodeId}
      data-focus-badge={row.badgeKind === "start" ? "start" : undefined}
      className="list-none py-0.5"
    >
      <div
        className={cn(
          "group/focus-task flex min-h-9 items-center gap-1 rounded-md pe-1 text-sidebar-foreground hover:bg-sidebar-row-hover",
          row.receded && "opacity-60 hover:opacity-100 focus-within:opacity-100",
        )}
      >
        <button
          type="button"
          data-sidebar-row={rowKey}
          data-sidebar-parent={parent}
          className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch rounded-md py-1.5 ps-(--sidebar-row-content-inset) pe-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={() => {
            if (!openDraft) return openGraph(environmentId, nodeId);
            openDraft({
              environmentId,
              nodeId,
              title: row.landmark ?? row.title,
              project: row.project,
              starterPrompt: row.starterPrompt,
              revision: row.revision,
            });
          }}
        >
          <CircleDashedIcon
            aria-hidden
            className="size-3.5 shrink-0 text-sidebar-muted-foreground"
          />
          <span id={id + "-title"} className="min-w-0 truncate text-sm font-medium" dir="auto">
            {row.landmark ?? row.title}
          </span>
          {!row.inRoster && row.priority ? (
            <TaskPriorityPill tag={taskPriorityTag(row.priority, false)} />
          ) : null}
          {row.taskKind === "goal" ? (
            <span
              data-task-kind="goal"
              className="inline-flex shrink-0 items-center rounded-sm bg-foreground/6 px-1 text-2xs/4 font-medium whitespace-nowrap text-muted-foreground"
            >
              {gt({ context: "task kind badge" })`Goal`}
            </span>
          ) : null}
        </button>
        {openDraft ? (
          // The title opens the draft, so the graph keeps a way in of its own.
          <button
            type="button"
            data-focus-task-graph=""
            aria-label={factoryRosterLabels.openInFactory}
            className="hidden size-6 shrink-0 items-center justify-center rounded-md text-sidebar-muted-foreground outline-none group-focus-within/focus-task:inline-flex group-hover/focus-task:inline-flex pointer-coarse:inline-flex hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => openGraph(environmentId, nodeId)}
          >
            <WorkflowIcon aria-hidden className="size-3.5" />
          </button>
        ) : null}
        {row.badgeKind !== "start" ? (
          <FocusBadgePill kind={row.badgeKind} inLineup={row.inRoster} />
        ) : (
          <button
            type="button"
            id={id + "-start"}
            data-sidebar-action-for={rowKey}
            aria-labelledby={`${id}-start ${id}-title`}
            aria-busy={busy || undefined}
            disabled={row.receded || !actions.canOperate(environmentId) || busy}
            className="inline-flex h-6 shrink-0 items-center rounded-md border border-sidebar-border bg-sidebar-foreground/4 px-2 text-xs font-medium text-sidebar-foreground outline-none hover:bg-sidebar-foreground/10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45"
            onClick={() => void start()}
          >
            {focusBadgeLabel("start", m)}
          </button>
        )}
        {rosterAction && onRosterAction ? (
          <button
            type="button"
            data-roster-action={rosterAction}
            aria-label={rosterAction === "add" ? gt`Add to lineup` : gt`Remove from lineup`}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-sidebar-muted-foreground opacity-0 outline-none group-focus-within/focus-task:opacity-100 group-hover/focus-task:opacity-100 pointer-coarse:opacity-100 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => onRosterAction(row.rosterKey, rosterAction)}
          >
            {rosterAction === "add" ? (
              <PlusIcon aria-hidden className="size-3.5" />
            ) : (
              <XIcon aria-hidden className="size-3.5" />
            )}
          </button>
        ) : null}
      </div>
    </li>
  );
}

const personalShelf = "shelf:chats-tasks";

/** Ready personal tasks and goals, above the Chats list. Start opens each as a normal chat. */
export function ChatsTasks({ focus, ...actions }: TaskActions & { focus: SidebarFocus }) {
  const gt = useGT();
  const { personalTasks: tasks, tasksExpanded, allTasksShown } = focus;
  if (!tasks.length) return null;
  const hidden = allTasksShown ? 0 : Math.max(0, tasks.length - PERSONAL_TASK_PREVIEW_COUNT);
  return (
    <>
      <li data-thread-selection-safe className="mx-0.5">
        <CollapsibleSectionHeader
          data-sidebar-row={personalShelf}
          expanded={tasksExpanded}
          tone="muted"
          onClick={focus.toggleTasks}
          accessory={<span className="shrink-0 font-normal tabular-nums">{tasks.length}</span>}
        >
          <T>Tasks & Goals</T>
        </CollapsibleSectionHeader>
      </li>
      {tasksExpanded ? (
        <>
          {tasks.slice(0, tasks.length - hidden).map((row) => (
            <FocusTask key={focusRowKey(row)} row={row} parent={personalShelf} actions={actions} />
          ))}
          {tasks.length > PERSONAL_TASK_PREVIEW_COUNT ? (
            <li data-thread-selection-safe>
              <button
                type="button"
                className={cn(actionStyle, "text-sidebar-muted-foreground")}
                aria-expanded={allTasksShown}
                onClick={focus.toggleAllTasks}
              >
                {allTasksShown ? gt`Show fewer tasks` : gt`Show ${{ count: hidden }} more tasks`}
              </button>
            </li>
          ) : null}
        </>
      ) : null}
      <li aria-hidden className="mx-2 mt-1 mb-1.5 border-b border-sidebar-border/70" />
    </>
  );
}

function ReviewBrief({ row, actions }: { row: FocusThreadRow; actions: FocusActions }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { thread, overview } = row;

  const ref = { environmentId: thread.environmentId, threadId: thread.id };
  const disabled = row.receded || !actions.canOperate(ref.environmentId);
  const safe = overview?.safeToClose ?? null;
  const verdict = workflowOneLine(overview?.verdict ?? "");
  return (
    <div data-thread-selection-safe className="@container/brief min-w-0" data-review-brief="">
      <div className="text-xs">
        <button
          className="flex min-h-6 w-full items-center gap-1 rounded-md px-0.5 py-0.5 text-left text-2xs font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <ListChecksIcon className="hidden size-3.5 shrink-0 @3xs/brief:block" aria-hidden />
          <span className="min-w-0 grow truncate" dir="auto">
            {verdict && !expanded ? verdict : <T>Overview</T>}
          </span>
          {safe !== null ? (
            <span
              className={cn(
                "shrink-0 text-right text-balance",
                safe ? "text-success-foreground" : "text-status-attention",
              )}
            >
              {safe ? gt`Safe to close` : gt`Check risk`}
            </span>
          ) : null}
          <ChevronDownIcon
            className={cn("size-3 shrink-0 transition-transform", expanded && "rotate-180")}
            aria-hidden
          />
        </button>
        {expanded ? (
          <>
            <dl className="space-y-3 border-t border-sidebar-border/60 px-2.5 py-3 leading-relaxed text-sidebar-foreground">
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
              ].map(([label, value, lead]) => (
                <div key={label}>
                  <dt className="mb-1 text-2xs font-medium text-sidebar-muted-foreground">
                    {label}
                  </dt>
                  <dd className={cn("min-w-0", lead && "font-medium")}>
                    {value ? (
                      <TaskMarkdown text={value} environmentId={thread.environmentId} compact />
                    ) : (
                      gt`Not reported`
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            <div className="grid grid-cols-2 items-center gap-0.5 border-t border-sidebar-border/70 p-1">
              <button
                type="button"
                disabled={disabled}
                onClick={() => actions.onSettle(ref)}
                className={cn(
                  actionStyle,
                  "col-span-2 justify-center gap-1.5 bg-sidebar-foreground/7 disabled:opacity-45",
                )}
              >
                <CheckIcon aria-hidden className="size-3.5" />
                <T>Approve & settle</T>
              </button>
              <button
                type="button"
                className={cn(actionStyle, "flex-auto justify-center")}
                onClick={() => actions.onOpen(ref)}
              >
                <T>Open chat</T>
              </button>
              <button
                type="button"
                disabled={disabled}
                className={cn(actionStyle, "flex-auto justify-center gap-1 disabled:opacity-45")}
                aria-label={gt`Snooze for one hour`}
                onClick={() => actions.onSnooze(ref)}
              >
                <Clock3Icon aria-hidden className="size-3" />
                <T>Snooze</T>
              </button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
