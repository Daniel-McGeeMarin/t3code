import {
  pointerWithin,
  useDraggable,
  useDroppable,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core";
import { arrayMove } from "@dnd-kit/sortable";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ResolvedKeybindingsConfig, ScopedThreadRef } from "@t3tools/contracts";
import {
  CircleDashedIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  Clock3Icon,
  ListChecksIcon,
  CheckIcon,
  PlusIcon,
  PinIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { TaskMarkdown } from "../graph/TaskMarkdown";
import { TaskPriorityPill } from "../graph/TaskPriorityPill";
import { toggleTaskGraph } from "../graph/navigation";
import { useSidebar } from "../ui/sidebar";
import { Link, useLocation, useRouter } from "@tanstack/react-router";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  customerWatchSummary,
  groupWatchByPhase,
  focusBadgeLabel,
  focusLanes,
  focusRowKey,
  focusRowLabel,
  focusWaitingReason,
  focusTime,
  isFocusThreadRow,
  PERSONAL_TASK_PREVIEW_COUNT,
  rosterHasOpenSlot,
  selectFocus,
  selectPersonalTasks,
  supportsFocus,
  taskPriorityTag,
  visibleFocusRows,
  defaultFocusExpansion,
  type CustomerWatchItem,
  type WatchHealth,
  type FocusLane,
  type FocusRow,
  type FocusShelf,
  type FocusTaskRow,
  type FocusThreadRow,
} from "@t3tools/client-runtime/state/focus";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import { workflowOneLine } from "@t3tools/client-runtime/workflows";
import { T, useGT, useMessages } from "gt-react";
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";

import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import {
  factoryRosterLabels,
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
import { WarRoomCard, WarRoomGroupLabel, WarRoomHealthPill, WarRoomRow } from "../watch/WarRoom";
import { JumpHintBadge } from "./SidebarThreadRow";
import { RosterStepper } from "./RosterStepper";

export function useSidebarFocus(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly factorySettled: {
    readonly limit: number;
    readonly hasOlder: boolean;
    readonly loading: boolean;
    readonly failed: boolean;
    readonly show: (limit: number, loaded: number) => void;
  };
  readonly allThreads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly highPriorityThreadKeys: ReadonlySet<string>;
  readonly now: string;
  readonly searching: boolean;
}) {
  const servers = useAtomValue(focusEnvironment.servers);
  const preferredEnvironmentId = useAtomValue(defaultGraphEnvironmentAtom);
  const router = useRouter();
  const graph = useLocation({ select: (location) => location.pathname === "/graph" });
  const { isMobile, setOpenMobile } = useSidebar();
  const [selected, setSelected] = useFocusPreference();
  const available = supportsFocus(servers);
  const active = available && selected && !input.searching;
  useAtomMount(active ? focusEnvironment.mountRows : focusEnvironment.inactive);
  // Keep the Task Graph warm in cache while Factory is available so Alt+E / Graph opens instantaneously.
  useAtomMount(
    available && preferredEnvironmentId
      ? focusEnvironment.graph({ environmentId: preferredEnvironmentId })
      : focusEnvironment.inactive,
  );
  const graphAction = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const [expanded, setExpanded] = useState(defaultFocusExpansion);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the command exists only on a sidebar connected to a supporting server
  useEffect(() => {
    if (!available) return;
    return registerCommands({
      "sidebar.focus": (event) => {
        event.preventDefault();
        if (event.repeat) return;
        toggleSidebarFocus();
        if (graph) void toggleTaskGraph(router);
      },
      "sidebar.factory": (event) => {
        event.preventDefault();
        if (event.repeat) return;
        setSidebarFocus(true);
        if (graph) void toggleTaskGraph(router);
      },
      "sidebar.chats": (event) => {
        event.preventDefault();
        if (event.repeat) return;
        setSidebarFocus(false);
        if (graph) void toggleTaskGraph(router);
      },
      "graph.toggle": (event) => {
        event.preventDefault();
        if (event.repeat) return;
        if (isMobile) setOpenMobile(false);
        void toggleTaskGraph(router);
      },
    });
  }, [available, graph, isMobile, router, setOpenMobile]);
  const lineup = useFactoryRosterSettings();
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
  return {
    available,
    selected,
    graph,
    select: (value: string) => {
      if (value !== "graph") setSelected(value === "focus");
      if (graph !== (value === "graph")) {
        if (isMobile) setOpenMobile(false);
        void toggleTaskGraph(router);
      }
    },
    view,
    rows,
    factorySettled: input.factorySettled,
    visibleSettled: view?.settled.slice(0, input.factorySettled.limit) ?? [],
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
        const targetEnv = preferredEnvironmentId ?? row.thread.environmentId;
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
    resizeRoster: (delta: 1 | -1) => lineup.resize(delta, view?.roster ?? null),
    fillRoster: lineup.fill,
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
  if (!focus.available) return null;
  const hint = (command: "sidebar.factory" | "sidebar.chats" | "graph.toggle") =>
    showJumpHints && keybindings ? shortcutLabelForCommand(keybindings, command) : null;
  const factoryHint = hint("sidebar.factory");
  const chatsHint = hint("sidebar.chats");
  const graphHint = hint("graph.toggle");
  const renderTab = (label: ReactNode, badge: string | null) =>
    badge ? (
      <span className="grid place-items-center [&>*]:col-start-1 [&>*]:row-start-1">
        <span className="invisible">{label}</span>
        <JumpHintBadge label={badge} />
      </span>
    ) : (
      label
    );
  return (
    <div className="mx-1 mt-1.5 mb-1" data-thread-selection-safe>
      <ToggleGroup
        className="w-full"
        aria-label={gt`Thread view`}
        value={[focus.graph ? "graph" : focus.selected ? "focus" : "all"]}
        onValueChange={(value) => {
          if (value[0]) focus.select(value[0]);
        }}
      >
        <Toggle className="flex-1" value="focus">
          {renderTab(<T>Factory</T>, factoryHint)}
        </Toggle>
        <Toggle className="flex-1" value="all">
          {renderTab(<T>Chats</T>, chatsHint)}
        </Toggle>
        <Toggle className="flex-1" value="graph">
          {renderTab(<T>Graph</T>, graphHint)}
        </Toggle>
      </ToggleGroup>
    </div>
  );
}

function ShelfStatus({ shelf }: { shelf: FocusShelf }) {
  const gt = useGT();
  switch (shelf.status) {
    case "loading":
      return null;
    case "partial":
      return gt`Partial`;
    case "offline":
      return gt`Offline`;
    case "unauthorized":
      return null;
    case "stale":
      return shelf.asOf ? gt`as of ${{ time: focusTime(shelf.asOf) }}` : gt`Offline`;
    case "live":
      return shelf.rows.length;
  }
}

const actionStyle =
  "inline-flex min-h-7 items-center rounded-md px-2 text-xs font-medium text-sidebar-foreground hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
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
  renderSettled,
  ...actions
}: FocusActions & {
  focus: SidebarFocus;
  renderRow: (row: FocusThreadRow, lane: FocusLane) => ReactNode;
  renderSettled: (thread: EnvironmentThreadShell) => ReactNode;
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
        <T>Factory is clean. Triage tasks from Intake or open the Task Graph.</T>
      </p>
      <button
        type="button"
        className={cn(actionStyle, "gap-1.5 border border-sidebar-border")}
        onClick={focus.openGraph}
      >
        <WorkflowIcon aria-hidden className="size-3.5" />
        <T>Open Graph</T>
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
      {emptyState}
      {view.watch.length || view.watchHealth ? (
        <CustomerWatch
          watch={view.watch}
          health={view.watchHealth}
          now={focus.now}
          onOpen={actions.onOpen}
        />
      ) : null}
      {(view.empty ? [] : focusLanes).map((lane) => {
        const shelf = view.shelves[lane];
        if (lane === "working") return null;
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
                        {lane === "waiting" && shelf.status === "live" ? (
                          `(${shelf.rows.length})`
                        ) : lane === "now" && shelf.status === "live" ? (
                          // Members asking for you sit in Blocked and still hold their slots.
                          <span
                            aria-label={gt`${{ filled: view.roster.filled }} of ${{ size: view.roster.size }} lineup slots filled`}
                          >
                            {view.roster.filled}/{view.roster.size}
                          </span>
                        ) : (
                          <ShelfStatus shelf={shelf} />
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
                const content =
                  row.kind === "task" ? (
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
                      {renderRow(row, lane)}
                      {row.taskCompleted ? (
                        <li
                          data-thread-selection-safe
                          className="mx-2 -mt-0.5 mb-1 flex items-center gap-1 text-2xs font-medium text-success-foreground"
                        >
                          <CheckIcon aria-hidden className="size-3" />
                          {factoryRosterLabels.done}
                        </li>
                      ) : (lane === "now" || lane === "waiting") && row.badgeKind === "review" ? (
                        <ReviewBrief row={row} actions={actions} />
                      ) : focusWaitingReason(row, lane) ? (
                        <li
                          data-thread-selection-safe
                          data-waiting-on=""
                          className="mx-1 -mt-0.5 mb-1 line-clamp-2 px-2.5 text-2xs/4 text-sidebar-muted-foreground wrap-anywhere"
                          dir="auto"
                        >
                          {focusRowLabel(row, m)}
                        </li>
                      ) : null}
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
                      aria-label={gt`Empty slot. Pick a task in the Graph`}
                      onClick={focus.openGraph}
                    >
                      <PlusIcon aria-hidden className="size-3.5 shrink-0" />
                      <span className="truncate">
                        <T>Empty slot</T>
                      </span>
                    </button>
                    {view.shelves.waiting.rows.some(
                      (row) => !view.roster.benchedKeys.has(row.rosterKey),
                    ) ? (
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
      <FactorySettled focus={focus} renderRow={renderSettled} />
    </>
  );
}

function FactorySettled({
  focus,
  renderRow,
}: {
  focus: SidebarFocus;
  renderRow: (thread: EnvironmentThreadShell) => ReactNode;
}) {
  const gt = useGT();
  const { factorySettled, visibleSettled, view } = focus;
  const count = view?.settled.length ?? 0;
  const { limit, hasOlder, loading, failed, show } = factorySettled;
  const expanded = limit > 0;
  if (!expanded && !count && !hasOlder) return null;
  return (
    <>
      <li data-thread-selection-safe className="mx-0.5 mt-1">
        <CollapsibleSectionHeader
          data-sidebar-row="shelf:settled"
          expanded={expanded}
          onClick={() => show(expanded ? 0 : THREAD_LIST_SETTLED_INITIAL_COUNT, count)}
          accessory={<span className="shrink-0 font-normal tabular-nums">({count})</span>}
        >
          {factoryRosterLabels.recent}
        </CollapsibleSectionHeader>
      </li>
      {visibleSettled.map(renderRow)}
      {expanded && (count > limit || hasOlder) ? (
        <li data-thread-selection-safe>
          <button
            type="button"
            data-sidebar-row="settled:more"
            data-sidebar-parent="shelf:settled"
            aria-disabled={loading}
            className={cn(actionStyle, "text-sidebar-muted-foreground")}
            onClick={() => {
              if (!loading)
                show(
                  failed ? limit : visibleSettled.length + THREAD_LIST_SETTLED_PAGE_COUNT,
                  count,
                );
            }}
          >
            {loading
              ? gt`Loading`
              : failed
                ? gt`Could not load older threads. Retry`
                : gt`Show more`}
          </button>
        </li>
      ) : null}
    </>
  );
}

interface FocusActions {
  onOpen: (ref: ScopedThreadRef) => void;
  /** Opens the chat a task just started, with the server's draft when it sent none. */
  onStartTask: (ref: ScopedThreadRef, draft?: string) => void;
  canOperate: (environmentId: EnvironmentId) => boolean;
  onSettle: (ref: ScopedThreadRef) => void;
  onSnooze: (ref: ScopedThreadRef) => void;
}

type TaskActions = Pick<FocusActions, "onStartTask" | "canOperate">;

/** A ready task with no chat yet. The title opens it in the graph. Start creates its chat. */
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
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const command = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const { environmentId, nodeId } = row;
  const rowKey = focusRowKey(row);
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
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Couldn’t confirm the task update`,
        description: isFocusRequestError(failure)
          ? failure.message
          : gt`Check the latest graph before trying again.`,
      });
    }
  };
  return (
    <li
      data-thread-selection-safe
      data-focus-task={nodeId}
      data-focus-badge="start"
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
            if (isMobile) setOpenMobile(false);
            void router.navigate({
              to: "/graph",
              search: { env: environmentId, node: nodeId },
              state: { graphOrigin: router.state.location.state.__TSR_index },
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

const watchPreference = Schema.NullOr(
  Schema.Struct({
    collapsed: Schema.Boolean,
    acknowledged: Schema.Array(Schema.String),
  }),
);
/** Mitigated incidents can wait for days. The sidebar lists a few, the War Room lists all. */
const SIDEBAR_MITIGATED_LIMIT = 3;

function CustomerWatch({
  watch,
  health,
  now,
  onOpen,
}: {
  watch: readonly CustomerWatchItem[];
  health: WatchHealth | null;
  now: string;
  onOpen: FocusActions["onOpen"];
}) {
  const gt = useGT();
  const summary = customerWatchSummary(watch);
  const groups = groupWatchByPhase(watch);
  const [preference, setPreference] = useLocalStorage(
    "t3code:customerWatchCollapsed",
    null,
    watchPreference,
  );
  const emergencies = watch
    .filter((item) => item.tone === "red")
    .map((item) => item.incident.generation);
  const expanded = preference
    ? !preference.collapsed ||
      emergencies.some((generation) => !preference.acknowledged.includes(generation))
    : summary.hasEmergency || summary.activeFire > 0;
  const hiddenMitigated = Math.max(0, groups.mitigated.length - SIDEBAR_MITIGATED_LIMIT);
  return (
    <li
      data-thread-selection-safe
      className={cn(
        "mx-1 mb-1.5 pb-1",
        // Urgency belongs to the card that needs a decision, never to the whole section.
        "border-b border-sidebar-border/70",
      )}
      aria-label={gt`War Room`}
    >
      <div className="relative">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() =>
            setPreference({
              collapsed: expanded,
              acknowledged: [...new Set([...(preference?.acknowledged ?? []), ...emergencies])],
            })
          }
          className="flex w-full flex-col gap-1 rounded-md px-1.5 py-1.5 text-left text-xs font-medium text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex w-full items-center gap-1.5 pe-7">
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3 shrink-0", !expanded && "-rotate-90")}
            />
            <T>War Room</T>
          </span>
          {/* The groups below carry the counts while the section is open. */}
          <span className={expanded ? "sr-only" : "flex flex-wrap gap-1 text-2xs/4 tabular-nums"}>
            {summary.needsDecision > 0 ? (
              <span className="rounded-full bg-destructive px-1.5 font-semibold text-white">{gt`${{ count: summary.needsDecision }} needs decision`}</span>
            ) : null}
            {summary.activeFire > 0 ? (
              <span className="rounded-full bg-status-critical/15 px-1.5 text-status-critical">{gt`${{ count: summary.activeFire }} active fire`}</span>
            ) : null}
            {summary.onGuard > 0 ? (
              <span className="rounded-full bg-info/12 px-1.5 text-info-foreground">{gt`${{ count: summary.onGuard }} on guard`}</span>
            ) : null}
            {summary.mitigated > 0 ? (
              <span className="rounded-full bg-success/15 px-1.5 text-success-foreground">{gt`${{ count: summary.mitigated }} mitigated`}</span>
            ) : null}
          </span>
          {health ? (
            <span className="flex">
              <WarRoomHealthPill health={health} />
            </span>
          ) : null}
        </button>
        <Link
          to="/customer-watch"
          search={{}}
          aria-label={gt`Open the War Room`}
          title={gt`Open the War Room`}
          className="absolute end-0 top-0 flex size-7 items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ArrowUpRightIcon aria-hidden className="size-3.5" />
        </Link>
      </div>
      {expanded
        ? (["active_fire", "on_guard", "mitigated"] as const).map((phase) => {
            const items = groups[phase];
            if (!items.length) return null;
            const listed = phase === "mitigated" ? items.slice(0, SIDEBAR_MITIGATED_LIMIT) : items;
            return (
              <section key={phase} data-war-room-group={phase} className="mt-1 space-y-1">
                <WarRoomGroupLabel phase={phase} count={items.length} className="px-1.5" />
                {listed.map((item) =>
                  // A fire or a pending decision gets the whole card. The rest stay one row.
                  phase === "active_fire" || item.tone === "red" ? (
                    <WarRoomCard
                      key={item.incident.generation}
                      item={item}
                      now={now}
                      density="sidebar"
                      onOpen={onOpen}
                    />
                  ) : (
                    <WarRoomRow key={item.incident.generation} item={item} now={now} />
                  ),
                )}
                {phase === "mitigated" && hiddenMitigated > 0 ? (
                  <Link
                    to="/customer-watch"
                    search={{}}
                    className="block rounded-md px-1.5 py-1 text-2xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    {gt`${{ count: hiddenMitigated }} more in the War Room`}
                  </Link>
                ) : null}
              </section>
            );
          })
        : null}
    </li>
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
    <li
      data-thread-selection-safe
      className="@container/brief mx-1 mb-1.5 min-w-0"
      data-review-brief=""
    >
      <div
        className={cn(
          "rounded-lg border border-transparent text-xs",
          expanded && "border-sidebar-border/80 bg-card/40",
        )}
      >
        <button
          className="flex min-h-7 w-full items-center gap-1 rounded-md px-1.5 py-1 text-left text-2xs font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
    </li>
  );
}
