import { useAtomMount, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  CircleAlertIcon,
  ChevronDownIcon,
  Clock3Icon,
  ShieldCheckIcon,
  ListChecksIcon,
  CheckIcon,
} from "lucide-react";
import { TaskMarkdown } from "../graph/TaskMarkdown";
import { toggleTaskGraph } from "../graph/navigation";
import { useSidebar } from "../ui/sidebar";
import { Link, useLocation, useRouter } from "@tanstack/react-router";
import {
  focusLanes,
  focusRowLabel,
  focusWaitingReason,
  focusTime,
  focusCountdown,
  selectFocus,
  supportsFocus,
  visibleFocusRows,
  defaultFocusExpansion,
  type CustomerWatchItem,
  type FocusLane,
  type FocusRow,
  type FocusShelf,
} from "@t3tools/client-runtime/state/focus";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { workflowOneLine } from "@t3tools/client-runtime/workflows";
import { useWatchActions } from "../../hooks/useWatchActions";
import { T, useGT, useMessages } from "gt-react";
import { Fragment, useEffect, useState, type ReactNode } from "react";

import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { useFocusPreference, toggleSidebarFocus } from "../../hooks/useFocusPreference";
import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { registerCommands } from "../../shortcuts/dispatcher";
import { focusEnvironment } from "../../state/focus";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export function useSidebarFocus(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly allThreads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly highPriorityThreadKeys: ReadonlySet<string>;
  readonly now: string;
  readonly searching: boolean;
}) {
  const servers = useAtomValue(focusEnvironment.servers);
  const router = useRouter();
  const graph = useLocation({ select: (location) => location.pathname === "/graph" });
  const { isMobile, setOpenMobile } = useSidebar();
  const [selected, setSelected] = useFocusPreference();
  const available = supportsFocus(servers);
  const active = available && selected && !input.searching;
  useAtomMount(active ? focusEnvironment.mountRows : focusEnvironment.inactive);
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
      "graph.toggle": (event) => {
        event.preventDefault();
        if (event.repeat) return;
        if (isMobile) setOpenMobile(false);
        void toggleTaskGraph(router);
      },
    });
  }, [available, graph, isMobile, router, setOpenMobile]);
  const view = active ? selectFocus({ ...input, servers }) : null;
  const rows = view
    ? focusLanes.flatMap((lane) =>
        visibleFocusRows(view, lane, expanded).map((row) => ({ ...row, lane })),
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
    expanded,
    now: input.now,
    toggle: (lane: FocusLane | "extraBlocked") =>
      setExpanded((current) => ({ ...current, [lane]: !current[lane] })),
  };
}
type SidebarFocus = ReturnType<typeof useSidebarFocus>;

export function FocusSwitch({ focus }: { focus: SidebarFocus }) {
  const gt = useGT();
  if (!focus.available) return null;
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
          <T>Focus</T>
        </Toggle>
        <Toggle className="flex-1" value="all">
          <T>All</T>
        </Toggle>
        <Toggle className="flex-1" value="graph">
          <T>Graph</T>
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
      return shelf.over
        ? gt`${{ count: shelf.rows.length }} · ${{ over: shelf.over }} over`
        : shelf.rows.length;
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

export function FocusShelves({
  focus,
  renderRow,
  ...actions
}: FocusActions & {
  focus: SidebarFocus;
  renderRow: (row: FocusRow, lane: FocusLane) => ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const { view, expanded } = focus;
  if (!view) return null;
  if (view.empty)
    return (
      <li role="status" className="px-2 py-5 text-center text-xs text-sidebar-muted-foreground">
        <T>Nothing needs you</T>
      </li>
    );
  const labels = {
    blocked: gt`Blocked`,
    now: gt`Now`,
    review: gt`Ready for review`,
    waiting: gt`Waiting for slot`,
    working: gt`Working`,
  };
  return (
    <>
      {view.watch.length ? (
        <CustomerWatch watch={view.watch} now={focus.now} onOpen={actions.onOpen} />
      ) : null}
      {focusLanes.map((lane) => {
        const shelf = view.shelves[lane];
        if (lane === "waiting" && !shelf.rows.length) return null;
        const pending = shelf.status === "loading";
        return (
          <Fragment key={lane}>
            <li data-thread-selection-safe className="mx-0.5 mt-1 first:mt-0">
              <CollapsibleSectionHeader
                data-sidebar-row={"shelf:focus-" + lane}
                expanded={expanded[lane]}
                tone={lane === "blocked" && shelf.rows.length > 0 ? "emphasized" : "muted"}
                onClick={() => focus.toggle(lane)}
                accessory={
                  pending || shelf.status === "unauthorized" ? undefined : (
                    <span
                      className={cn(
                        "shrink-0 font-normal tabular-nums",
                        shelf.over > 0 && shelf.status === "live" && "text-status-attention",
                      )}
                    >
                      {lane === "waiting" && shelf.status === "live" ? (
                        `(${shelf.rows.length})`
                      ) : (
                        <ShelfStatus shelf={shelf} />
                      )}
                    </span>
                  )
                }
              >
                {labels[lane]}
              </CollapsibleSectionHeader>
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
              visibleFocusRows(view, lane, expanded).map((row) => (
                <Fragment
                  key={scopedThreadKey({
                    environmentId: row.thread.environmentId,
                    threadId: row.thread.id,
                  })}
                >
                  {renderRow(row, lane)}
                  {lane === "review" || lane === "waiting" ? (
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
              ))
            )}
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
    </>
  );
}

interface FocusActions {
  onOpen: (ref: ScopedThreadRef) => void;
  canOperate: (environmentId: EnvironmentId) => boolean;
  onSettle: (ref: ScopedThreadRef) => void;
  onSnooze: (ref: ScopedThreadRef) => void;
}

function CustomerWatch({
  watch,
  now,
  onOpen,
}: {
  watch: readonly CustomerWatchItem[];
  now: string;
  onOpen: FocusActions["onOpen"];
}) {
  const gt = useGT();
  return (
    <li
      data-thread-selection-safe
      className="mx-1 mb-1.5 border-b border-sidebar-border/70 pb-2"
      aria-label={gt`Customer Watch`}
    >
      {watch.some((item) => item.tone !== "green") ? (
        <Link
          to="/customer-watch"
          search={{}}
          className="flex h-8 items-center px-1.5 text-xs font-medium text-sidebar-foreground/80 hover:text-sidebar-foreground"
        >
          <T>Customer Watch</T>
        </Link>
      ) : null}
      {watch.map((item) => (
        <WatchRow key={item.incident.generation} item={item} now={now} onOpen={onOpen} />
      ))}
    </li>
  );
}

function WatchRow({
  item,
  now,
  onOpen,
}: {
  item: CustomerWatchItem;
  now: string;
  onOpen: FocusActions["onOpen"];
}) {
  const gt = useGT();
  const m = useMessages();
  const actions = useWatchActions(item, onOpen);
  const { tone, incident, stale } = item;
  const expiry = focusCountdown(incident.hotpatch?.expiresAt ?? null, now, m);
  const customer = incident.customerName ?? incident.title;
  const label =
    expiry && !expiry.late
      ? gt`${{ customer }} · Hotpatch active (expires ${{ duration: expiry.text }})`
      : gt`${{ customer }} · Hotpatch active`;
  return (
    <button
      type="button"
      data-watch={tone}
      disabled={actions.busy}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-xs hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        tone === "red" && "bg-status-critical/10",
        stale && "opacity-70",
      )}
      onClick={tone === "green" ? actions.fix : actions.chat}
    >
      {tone === "green" ? (
        <>
          <ShieldCheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
          <span className="line-clamp-2 min-w-0 text-sidebar-muted-foreground wrap-anywhere">
            {label}
          </span>
        </>
      ) : (
        <>
          {tone === "red" ? (
            <CircleAlertIcon aria-hidden className="size-3.5 shrink-0 text-status-critical" />
          ) : (
            <span
              aria-hidden
              className="mx-1 size-1.5 shrink-0 rounded-full bg-status-attention motion-safe:animate-status-pulse"
              style={{ animationIterationCount: 3 }}
            />
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium" dir="auto">
              {incident.title}
            </span>
            <span
              className={cn(
                "mt-0.5 block text-2xs font-medium",
                tone === "red" ? "text-status-critical" : "text-status-attention",
              )}
            >
              {tone === "red" ? gt`Needs you` : gt`Diagnosing`}
              {stale ? gt` · Last known` : null}
            </span>
          </span>
        </>
      )}
    </button>
  );
}

function ReviewBrief({ row, actions }: { row: FocusRow; actions: FocusActions }) {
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
