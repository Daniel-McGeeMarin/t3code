// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import {
  alarmLabel,
  cleanEmergencyTitle,
  compactAlarmLabel,
  emergencySummary,
  fleetHudEmergencies,
  fleetHudIncidents,
  fleetMessReports,
  fleetOverrides,
  fleetUnmatchedActiveEmergencies,
  groupRings,
  hasFactoryIncidentFeed,
  incidentAlarmLabel,
  incidentAlarmTarget,
  incidentAffectedCustomersSummary,
  incidentChildChats,
  incidentHasActiveThread,
  incidentPrimaryChat,
  incidentLeadFixMeta,
  incidentLivePhase,
  incidentSummary,
  incidentThreadKeys,
  taskEmergencyChildChats,
  taskEmergencyHasActiveThread,
  taskEmergencyLivePhase,
  taskPrimaryChat,
  taskThreadKeys,
  taskTurnLabel,
  latestWorkChat,
  type EmergencyPhaseBadge,
  type EmergencyTaskRecord,
  type FleetHudEmergency,
  type FleetHudIncident,
  type FleetMessAlert,
  type IncidentChildChat,
} from "@t3tools/client-runtime/state/factory-board";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { landmark } from "@t3tools/client-runtime/state/task-graph";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  type FactoryFounderOverride,
  type FactoryIncident,
  type FactoryTaskSnapshot,
} from "@t3tools/contracts/factory";
import { useGT } from "gt-react";
import {
  BellOffIcon,
  CheckIcon,
  ChevronDownIcon,
  ClipboardCheckIcon,
  PinIcon,
  ShieldAlertIcon,
  SirenIcon,
  TriangleAlertIcon,
  WorkflowIcon,
  WrenchIcon,
} from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useFactoryCommand } from "../../hooks/useFactoryCommand";
import { useNowSecond } from "../../hooks/useNowSecond";
import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { emergencyThreadDisplaysAtom, factoryTasksAtom, focusEnvironment } from "../../state/focus";
import { useEnvironmentScope } from "../../state/session";
import { threadIntentHandlers, useWarmLineupThreads } from "../../state/threadPrefetch";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { FounderOverrideCard } from "../graph/astra/FounderOverrides";
import { RunStateBadge } from "../graph/astra/TaskRun";
import { useGraphCommands } from "../graph/useGraphCommands";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import {
  AffectedCustomers,
  alertChip,
  emergencySurface,
  IncidentFacts,
  LivePhasePill,
  useIncidentLinks,
} from "./IncidentParts";
import { openIncidentCommand } from "./navigation";
import { factoryTaskSearch } from "./TurnPillBar";
import { useSidebarMobile } from "../ui/sidebar";

const alarmTone: Record<FactoryTaskSnapshot["alarmState"], string> = {
  none: "",
  armed: "bg-warning/20 text-warning-foreground",
  firing: "bg-destructive text-white",
  cancelled: "bg-foreground/8 text-muted-foreground",
  acked: "bg-foreground/8 text-muted-foreground",
};

const alertHeader =
  "group flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md border px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
const alertHeaderTone = {
  calm: "border-warning/35 bg-warning/10 text-warning-foreground hover:bg-warning/15",
  loud: "border-destructive/35 bg-destructive/10 text-destructive-foreground hover:bg-destructive/15",
};

const openAlert =
  "flex min-w-0 cursor-pointer flex-col gap-1 px-2 py-1.5 text-start outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
// Only this row makes room for the actions, so the title below keeps the card's whole width.
const alertHeadline = "flex min-h-5 min-w-0 flex-wrap items-center gap-1 pe-21 sm:pe-18";
const alertTitle = "line-clamp-2 text-xs font-semibold wrap-anywhere text-sidebar-foreground";
const alertFacts =
  "flex min-w-0 flex-wrap items-center gap-1 text-2xs text-sidebar-muted-foreground";

/** The chat on screen. It has to stand out on every phase tint, in light and dark. */
const activeChat =
  "rounded-sm bg-foreground/10 ring-1 ring-inset ring-foreground/25 hover:bg-foreground/15";

const isSameThread = (a: ScopedThreadRef | null, b: ScopedThreadRef | null) =>
  a !== null && b !== null && scopedThreadKey(a) === scopedThreadKey(b);

function ActiveChatDot() {
  return <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />;
}

/** Which agent a card's own chat is. */
function AgentRole({ label, active }: { label: string; active: boolean }) {
  return (
    <span
      data-emergency-agent=""
      className="flex min-w-0 items-center gap-1.5 text-2xs font-semibold"
    >
      {active ? <ActiveChatDot /> : null}
      {label}
    </span>
  );
}

function DismissedChip() {
  return (
    <span data-emergency-dismissed="" className={cn(alertChip, alarmTone.cancelled)}>
      Dismissed
    </span>
  );
}

function alertCard(tone: EmergencyPhaseBadge["tone"], ringing = false) {
  return cn(
    "relative flex min-w-0 overflow-hidden rounded-md border",
    emergencySurface[tone],
    ringing && "border-destructive bg-destructive/15 text-destructive-foreground",
  );
}

function IconAction({
  label,
  tooltip = label,
  ...props
}: Omit<ComponentProps<typeof Button>, "aria-label"> & { label: string; tooltip?: string }) {
  return (
    <SharedTooltipTrigger
      label={tooltip}
      render={<Button type="button" size="icon-xs" variant="ghost" aria-label={label} {...props} />}
    />
  );
}

function OpenInFactory({ onClick }: { onClick: () => void }) {
  return (
    <IconAction label="Open task in Factory" onClick={onClick}>
      <WorkflowIcon aria-hidden />
    </IconAction>
  );
}

/**
 * War Room, Factory and Dismiss, in the corner of an alert beside its phase. A dismissed alert,
 * here only while its chat is open, offers the way back to the HUD instead.
 */
function AlertActions({
  pinned,
  canDismiss,
  busy,
  onOpenWarRoom,
  onOpenGraph,
  onDismiss,
  onPin,
}: {
  pinned: boolean;
  canDismiss: boolean;
  busy: boolean;
  onOpenWarRoom?: (() => void) | undefined;
  onOpenGraph?: (() => void) | undefined;
  onDismiss: () => Promise<boolean> | boolean | void;
  onPin?: (() => Promise<boolean>) | undefined;
}) {
  return (
    <div className="absolute end-1 top-1 flex">
      {onOpenWarRoom ? (
        <IconAction
          label="Open War Room"
          tooltip="Open War Room & agent graph"
          data-incident-war-room=""
          onClick={onOpenWarRoom}
        >
          <ShieldAlertIcon aria-hidden />
        </IconAction>
      ) : null}
      {onOpenGraph ? <OpenInFactory onClick={onOpenGraph} /> : null}
      {pinned ? (
        <IconAction
          label="Mitigated / Dismiss"
          tooltip="Mitigated / Dismiss (clears alert HUD only; task continues)"
          data-emergency-dismiss=""
          disabled={busy || !canDismiss}
          onClick={() => void onDismiss()}
        >
          <CheckIcon aria-hidden />
        </IconAction>
      ) : onPin ? (
        <IconAction
          label="Pin to HUD"
          tooltip="Pin to HUD (dismissed; shown while its chat is open)"
          data-emergency-pin=""
          disabled={busy || !canDismiss}
          onClick={() => void onPin()}
        >
          <PinIcon aria-hidden />
        </IconAction>
      ) : null}
    </div>
  );
}

const openLabel = (title: string, hasChat: boolean, agent = "lead") =>
  `Emergency: ${title}. ${hasChat ? `Open ${agent} chat` : "Open War Room"}`;

/**
 * One emergency on the HUD. It stays until a person dismisses it, whatever the task
 * does, so it shows the alarm and the task's own state side by side: an agent that
 * already called the task done is visible here without clearing the alert.
 */
export function EmergencyPill({
  task,
  ringKeys = [],
  hasChat = false,
  chat,
  isActive = false,
  roleLabel,
  showRole = false,
  pinned = true,
  canDismiss,
  busy,
  onOpen,
  onOpenWarRoom,
  onOpenGraph,
  onDismiss,
  onPin,
  children,
}: {
  task: EmergencyTaskRecord;
  ringKeys?: readonly string[];
  /** Whether `onOpen` leads to a chat. Before the first turn it can only be the War Room. */
  hasChat?: boolean;
  /** That chat, so pointing at the card can load it early. */
  chat?: ScopedThreadRef | null;
  /** Whether the chat `onOpen` leads to is the one on screen. */
  isActive?: boolean;
  /** Which agent that chat is, for accessibility labels and multi-agent distinction. */
  roleLabel?: string | undefined;
  /** Whether to show the role pill visibly on the card. */
  showRole?: boolean | undefined;
  /** False once dismissed. It then shows only while its chat is open. */
  pinned?: boolean;
  /** Only a signed-in operator clears an alert. An agent has no way to. */
  canDismiss: boolean;
  busy: boolean;
  onOpen: () => void;
  onOpenWarRoom?: (() => void) | undefined;
  onOpenGraph?: (() => void) | undefined;
  onDismiss: () => Promise<boolean> | boolean | void;
  onPin?: (() => Promise<boolean>) | undefined;
  /** Rows for the emergency's other chats, inside the card. */
  children?: ReactNode;
}) {
  const id = useId();
  const now = useNowSecond();
  const alarmState = task.alarmState ?? "none";
  const alarm = alarmLabel(task, now);
  const turn = taskTurnLabel(task);
  const ringing = ringKeys.length > 0 || alarmState === "firing";
  const phase = taskEmergencyLivePhase(task);
  const title = cleanEmergencyTitle(task.title);
  const agentName = roleLabel && roleLabel !== "Lead Commander" ? roleLabel.toLowerCase() : "lead";
  return (
    <li
      data-emergency={task.id}
      data-alarm={alarmState}
      className={cn(alertCard(phase.tone, ringing), "flex-col")}
    >
      <button
        type="button"
        data-emergency-open=""
        data-emergency-active={isActive || undefined}
        aria-current={isActive ? "page" : undefined}
        aria-label={openLabel(title, hasChat, agentName)}
        aria-describedby={`${id}-phase ${id}-facts`}
        className={cn(openAlert, isActive && activeChat)}
        onClick={onOpen}
        {...threadIntentHandlers(chat)}
      >
        <span id={`${id}-phase`} className={alertHeadline}>
          <LivePhasePill badge={phase} />
          {alarm ? (
            <span data-alarm-status="" className={cn(alertChip, alarmTone[alarmState])}>
              {alarm}
            </span>
          ) : null}
          {pinned ? null : <DismissedChip />}
        </span>
        {showRole && roleLabel ? <AgentRole label={roleLabel} active={isActive} /> : null}
        <bdi className={alertTitle}>{title}</bdi>
        <span id={`${id}-facts`} className={alertFacts}>
          <RunStateBadge task={task} />
          {turn ? <span data-emergency-turn="">{turn}</span> : null}
        </span>
      </button>
      <AlertActions
        pinned={pinned}
        canDismiss={canDismiss}
        busy={busy}
        onOpenWarRoom={onOpenWarRoom}
        onOpenGraph={onOpenGraph}
        onDismiss={onDismiss}
        onPin={onPin}
      />
      {children}
      {ringKeys.map((key) => (
        <RingingThread key={key} ringKey={key} taskTitle={title} />
      ))}
    </li>
  );
}

function useCloseSidebar() {
  const { isMobile, setOpenMobile } = useSidebarMobile();
  return () => {
    if (isMobile) setOpenMobile(false);
  };
}

function RingingThread({ ringKey, taskTitle }: { ringKey: string; taskTitle?: string }) {
  const gt = useGT();
  const router = useRouter();
  const closeSidebar = useCloseSidebar();
  const ref = parseThreadKey(ringKey);
  const thread = useQuietThreadShell(ref);
  const environments = useEnvironmentIdentities();
  const label =
    environments.length > 1
      ? environments.find((env) => env.environmentId === ref.environmentId)?.label
      : null;
  const canOperate = useEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope);
  const updateMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const ring = thread?.ring;
  if (!ring) return null;
  // Under an emergency the chat may still carry the pager's raw title.
  const title = taskTitle === undefined ? thread.title : cleanEmergencyTitle(thread.title);
  const silence = async () => {
    const result = await updateMetadata({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, silenceRingAt: ring.triggeredAt },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      toastManager.add({ type: "error", title: gt`Couldn’t silence thread` });
  };
  return (
    <div
      data-thread-ringing={ring.triggeredAt}
      className="flex w-full min-w-0 items-center border-t border-current/15 pe-1 first:border-t-0"
    >
      <button
        type="button"
        className={cn(openAlert, "flex-1")}
        onClick={() => {
          closeSidebar();
          void router.navigate({ to: "/$environmentId/$threadId", params: ref });
        }}
        {...threadIntentHandlers(ref)}
      >
        <span className="flex min-w-0 max-w-full items-center gap-1.5 text-2xs">
          <SirenIcon aria-hidden className="size-3.5 shrink-0" />
          <span className={cn(alertChip, alarmTone.firing)}>{gt`Ringing`}</span>
          {label ? <bdi className="truncate">{label}</bdi> : null}
        </span>
        {title !== taskTitle ? <bdi className={alertTitle}>{title}</bdi> : null}
        {ring.reason ? <bdi className="text-2xs wrap-anywhere">{ring.reason}</bdi> : null}
      </button>
      <IconAction label={gt`Silence`} disabled={!canOperate} onClick={() => void silence()}>
        <BellOffIcon aria-hidden />
      </IconAction>
    </div>
  );
}

function Emergency({
  environmentId,
  task,
  pinned,
  ringKeys,
  activeThreadRef,
}: FleetHudEmergency & {
  ringKeys: readonly string[];
  activeThreadRef: ScopedThreadRef | null;
}) {
  const router = useRouter();
  const closeSidebar = useCloseSidebar();
  const canDismiss = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { busy, dismissEmergency } = useGraphCommands(environmentId, !canDismiss);
  const servers = useAtomValue(focusEnvironment.servers);
  const chat = taskPrimaryChat(task, environmentId, servers);
  const isActive = isSameThread(chat, activeThreadRef);
  // An earlier turn gets its own row, since the card opens the current one.
  const childChats = taskEmergencyChildChats({ environmentId, task }, activeThreadRef, servers);
  const displays = useAtomValue(emergencyThreadDisplaysAtom);
  const roleLabel = chat ? displays.get(threadKey(chat))?.roleLabel : undefined;
  const openGraph = () => {
    closeSidebar();
    void router.navigate({ to: "/graph", search: factoryTaskSearch(environmentId, task.id) });
  };
  const openWarRoom = () => {
    closeSidebar();
    void openIncidentCommand(router, task.id);
  };
  const openChat = (ref: NonNullable<typeof chat>) => {
    closeSidebar();
    void router.navigate({ to: "/$environmentId/$threadId", params: ref });
  };
  return (
    <EmergencyPill
      task={task}
      ringKeys={ringKeys}
      hasChat={chat !== null}
      chat={chat}
      isActive={isActive}
      roleLabel={roleLabel}
      showRole={isActive || childChats.length > 0}
      pinned={pinned}
      canDismiss={canDismiss}
      busy={busy}
      onOpen={() => (chat ? openChat(chat) : openWarRoom())}
      onOpenWarRoom={openWarRoom}
      onOpenGraph={openGraph}
      onDismiss={() => dismissEmergency(task.id)}
      onPin={() => dismissEmergency(task.id, false)}
    >
      {childChats.map((child) => (
        <ChildChat
          key={child.key}
          child={child}
          showStage
          onOpen={() => (child.ref ? openChat(child.ref) : openGraph())}
        />
      ))}
    </EmergencyPill>
  );
}

const childIcon = {
  active_fix: WrenchIcon,
  fix: WrenchIcon,
  audit: ClipboardCheckIcon,
  supporting: SirenIcon,
};

/** One agent working the outage beside the lead, a press away from its own chat. */
function ChildChat({
  child,
  showStage: showStageProp,
  onOpen,
}: {
  child: IncidentChildChat;
  showStage?: boolean;
  onOpen: () => void;
}) {
  // Only an outage's fix moves through stages. Its other roles would just repeat their name.
  const showStage = showStageProp ?? (child.kind === "active_fix" || child.kind === "fix");
  const step = showStage ? `${child.roleLabel} · ${child.stageLabel}` : child.roleLabel;
  const number = child.prNumber === null ? "" : `#${child.prNumber} `;
  const Icon = childIcon[child.kind];
  return (
    <button
      type="button"
      data-incident-chat={child.kind}
      data-emergency-active={child.isCurrent || undefined}
      aria-current={child.isCurrent ? "page" : undefined}
      aria-label={`${step}: ${number}${child.title}. ${child.ref ? "Open chat" : "Open in Factory"}`}
      className={cn(
        "flex w-full min-w-0 cursor-pointer items-start gap-1.5 border-t border-current/15 px-2 py-1.5 text-start text-2xs outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        child.isCurrent && activeChat,
      )}
      onClick={onOpen}
      {...threadIntentHandlers(child.ref)}
    >
      <Icon aria-hidden className="mt-0.5 size-3 shrink-0" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            "flex min-w-0 items-center gap-1.5 font-semibold",
            child.blocked && "text-destructive-foreground",
          )}
        >
          {child.isCurrent ? <ActiveChatDot /> : null}
          <span className="min-w-0 truncate">{step}</span>
        </span>
        <span
          className={cn(
            "truncate",
            child.isCurrent ? "text-sidebar-foreground" : "text-sidebar-muted-foreground",
          )}
        >
          {number ? <span className="tabular-nums">{number}</span> : null}
          <bdi>{child.title}</bdi>
        </span>
      </span>
    </button>
  );
}

function IncidentAlarm({ incident }: { incident: FactoryIncident }) {
  const label = incidentAlarmLabel(incident, useNowSecond());
  return label ? (
    <span data-alarm-status="" className={cn(alertChip, alarmTone[incident.alarmState])}>
      {label}
    </span>
  ) : null;
}

/**
 * One outage on the HUD, with every fire Factory folded into it. A ring from any of its
 * chats sits inside the card, so one outage never takes two rows.
 */
function Incident({
  entry,
  ringKeys,
  activeThreadRef,
}: {
  entry: FleetHudIncident;
  ringKeys: readonly string[];
  activeThreadRef: ScopedThreadRef | null;
}) {
  const { environmentId, incident, pinned } = entry;
  const closeSidebar = useCloseSidebar();
  const canDismiss = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { busy, dismissEmergency } = useGraphCommands(environmentId, !canDismiss);
  const servers = useAtomValue(focusEnvironment.servers);
  const { chat, openChat, openFactory, openRoom, openTask } = useIncidentLinks(entry, closeSidebar);
  const id = useId();
  const ringing = ringKeys.length > 0 || incident.alarmState === "firing";
  const phase = incidentLivePhase(incident);
  const customersNamed = incidentAffectedCustomersSummary(incident) !== null;
  const leadFix = incidentLeadFixMeta(incident, environmentId, servers);
  const title = cleanEmergencyTitle(incident.title);
  const childChats = incidentChildChats(incident, environmentId, servers, activeThreadRef);
  const primaryActive = isSameThread(chat, activeThreadRef);
  // The card's own chat is a fix or a related fire while the outage has no commander chat.
  const displays = useAtomValue(emergencyThreadDisplaysAtom);
  const agent = chat ? displays.get(threadKey(chat)) : undefined;
  return (
    <li
      data-incident={incident.id}
      data-incident-status={incident.status}
      data-alarm={incident.alarmState}
      className={cn(alertCard(phase.tone, ringing), "flex-col")}
    >
      <button
        type="button"
        data-incident-open=""
        data-emergency-active={primaryActive || undefined}
        aria-current={primaryActive ? "page" : undefined}
        aria-label={openLabel(
          title,
          chat !== null,
          agent && agent.role !== "lead" ? agent.roleLabel.toLowerCase() : undefined,
        )}
        aria-describedby={`${id}-phase ${id}-facts`}
        className={cn(openAlert, primaryActive && activeChat)}
        onClick={() => (chat ? openChat(chat) : openRoom())}
        {...threadIntentHandlers(chat)}
      >
        <span id={`${id}-phase`} className={alertHeadline}>
          <LivePhasePill badge={phase} />
          <IncidentAlarm incident={incident} />
          {pinned ? null : <DismissedChip />}
        </span>
        {agent && (primaryActive || childChats.length > 0) ? (
          <AgentRole label={agent.roleLabel} active={primaryActive} />
        ) : null}
        <bdi className={alertTitle}>{title}</bdi>
        <span id={`${id}-facts`} className="flex min-w-0 flex-col gap-1">
          <AffectedCustomers incident={incident} />
          <span className={alertFacts}>
            <IncidentFacts incident={incident} customersNamed={customersNamed} />
          </span>
          {leadFix ? (
            <span
              data-incident-lead-fix=""
              className={cn(
                "flex min-w-0 items-center gap-1.5 text-2xs font-semibold tabular-nums",
                leadFix.blocked && "text-destructive-foreground",
              )}
            >
              <WrenchIcon aria-hidden className="size-3 shrink-0" />
              {`Hotfix · ${leadFix.stageLabel}${leadFix.prNumber === null ? "" : ` #${leadFix.prNumber}`}`}
            </span>
          ) : null}
        </span>
      </button>
      <AlertActions
        pinned={pinned}
        canDismiss={canDismiss}
        busy={busy}
        onOpenWarRoom={openRoom}
        onOpenGraph={openFactory}
        onDismiss={() => dismissEmergency(incident.id)}
        onPin={() => dismissEmergency(incident.id, false)}
      />
      {childChats.map((child) => (
        <ChildChat
          key={child.key}
          child={child}
          onOpen={() => (child.ref ? openChat(child.ref) : openTask(child.taskId))}
        />
      ))}
      {ringKeys.map((key) => (
        <RingingThread key={key} ringKey={key} taskTitle={title} />
      ))}
    </li>
  );
}

type Alarm = Parameters<typeof alarmLabel>[0];

function Countdown({ alarm }: { alarm: Alarm }) {
  const now = useNowSecond();
  return (
    <span aria-label={alarmLabel(alarm, now) ?? undefined}>{compactAlarmLabel(alarm, now)}</span>
  );
}

/** The header speaks for the pinned alerts. A dismissed one is only here for its open chat. */
const dismissedSummary = { calm: true, alarm: undefined, label: "Dismissed" };

function AlertGroup({
  count,
  activeThreadRef,
  ownsActiveChat,
  summary,
  standalone,
  ringing,
  children,
}: {
  count: number;
  activeThreadRef: ScopedThreadRef | null;
  /** Whether one of these alerts owns the open chat. */
  ownsActiveChat: boolean;
  /** What the alerts say together. A ringing chat speaks over it. */
  summary: { calm: boolean; alarm: Alarm | undefined; label: string | null };
  /** Ringing chats that belong to no alert. */
  standalone: readonly string[];
  ringing: boolean;
  children: ReactNode;
}) {
  const gt = useGT();
  const activeThreadKey = activeThreadRef && scopedThreadKey(activeThreadRef);
  const [toggled, setToggled] = useState<boolean>();
  const [toggledIn, setToggledIn] = useState(activeThreadKey);
  // A collapse lasts only while its chat stays open, so coming back to an emergency shows its row.
  if (toggledIn !== activeThreadKey) {
    setToggledIn(activeThreadKey);
    if (toggled === false) setToggled(undefined);
  }
  const open = toggled ?? (count === 1 || ownsActiveChat);
  const revealKey = open && ownsActiveChat ? activeThreadKey : null;
  const list = useRef<HTMLUListElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scrolls the open chat's row into view in the list's DOM once it is on screen.
  useLayoutEffect(() => {
    if (revealKey === null) return;
    const row = list.current?.querySelector<HTMLElement>('[data-emergency-active="true"]');
    if (typeof row?.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
  }, [revealKey]);
  const calm = !ringing && summary.calm;
  const alarm = ringing ? undefined : summary.alarm;
  const label = ringing ? gt`Ringing` : summary.label;
  return (
    <Collapsible open={open} onOpenChange={setToggled}>
      <CollapsibleTrigger
        className={cn(alertHeader, calm ? alertHeaderTone.calm : alertHeaderTone.loud)}
      >
        <span
          aria-hidden
          className={cn("size-1.5 shrink-0 rounded-full", calm ? "bg-warning" : "bg-destructive")}
        />
        <span className="min-w-0 flex-1 truncate text-start font-semibold">
          {count} {count === 1 ? "Emergency" : "Emergencies"}
        </span>
        {alarm || label ? (
          <span className={cn(alertChip, "bg-background/60")}>
            {alarm ? <Countdown alarm={alarm} /> : label}
          </span>
        ) : null}
        <ChevronDownIcon
          aria-hidden
          className="size-3.5 shrink-0 transition-transform group-aria-expanded:rotate-180 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <ul
          ref={list}
          className="max-h-[min(40dvh,24rem)] space-y-1 overflow-y-auto overscroll-contain pt-1"
        >
          {standalone.map((key) => (
            <li key={key} className={alertCard("critical", true)}>
              <RingingThread ringKey={key} />
            </li>
          ))}
          {children}
        </ul>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function Emergencies({
  entries,
  rings,
  activeThreadRef,
}: {
  entries: readonly FleetHudEmergency[];
  rings: ReadonlyMap<string, string>;
  activeThreadRef: ScopedThreadRef | null;
}) {
  const servers = useAtomValue(focusEnvironment.servers);
  const { alerts, standalone } = groupRings(entries, rings, (entry) =>
    taskThreadKeys(entry, servers),
  );
  const pinned = entries.filter((entry) => entry.pinned);
  const { calm, alarm, phase } = emergencySummary(pinned);
  const ownsActiveChat = entries.some((entry) =>
    taskEmergencyHasActiveThread(entry, activeThreadRef, servers),
  );
  return (
    <AlertGroup
      count={entries.length + standalone.length}
      activeThreadRef={activeThreadRef}
      ownsActiveChat={ownsActiveChat}
      summary={pinned.length ? { calm, alarm, label: phase } : dismissedSummary}
      standalone={standalone}
      ringing={rings.size > 0}
    >
      {alerts.map(({ entry, ringKeys }) => (
        <Emergency
          key={entry.task.id}
          {...entry}
          ringKeys={ringKeys}
          activeThreadRef={activeThreadRef}
        />
      ))}
    </AlertGroup>
  );
}

function Incidents({
  entries,
  rings,
  activeThreadRef,
}: {
  entries: readonly FleetHudIncident[];
  rings: ReadonlyMap<string, string>;
  activeThreadRef: ScopedThreadRef | null;
}) {
  const servers = useAtomValue(focusEnvironment.servers);
  const { alerts, standalone } = groupRings(entries, rings, ({ environmentId, incident }) =>
    incidentThreadKeys(incident, environmentId, servers),
  );
  const pinned = entries.filter((entry) => entry.pinned);
  const { calm, alarm, statusLabel } = incidentSummary(pinned);
  const ownsActiveChat = entries.some((entry) =>
    incidentHasActiveThread(entry, activeThreadRef, servers),
  );
  return (
    <AlertGroup
      count={entries.length + standalone.length}
      activeThreadRef={activeThreadRef}
      ownsActiveChat={ownsActiveChat}
      summary={
        pinned.length
          ? { calm, alarm: alarm && incidentAlarmTarget(alarm), label: statusLabel }
          : dismissedSummary
      }
      standalone={standalone}
      ringing={rings.size > 0}
    >
      {alerts.map(({ entry, ringKeys }) => (
        <Incident
          key={entry.incident.id}
          entry={entry}
          ringKeys={ringKeys}
          activeThreadRef={activeThreadRef}
        />
      ))}
    </AlertGroup>
  );
}

const messName: Record<FleetMessAlert["kind"], string> = {
  mess_report: "Mess Report",
  release_paused: "Release Paused",
};

/** One mess. It opens the task's work chat, or the task itself before it has one. */
function MessAlert({ alert }: { alert: FleetMessAlert }) {
  const { environmentId, task, kind, summary, blastRadius } = alert;
  const router = useRouter();
  const closeSidebar = useCloseSidebar();
  const chat = latestWorkChat(task, environmentId);
  const label = `${landmark(task)} · ${messName[kind]}`;
  const openGraph = () => {
    closeSidebar();
    void router.navigate({ to: "/graph", search: factoryTaskSearch(environmentId, task.id) });
  };
  const openChat = (ref: NonNullable<typeof chat>) => {
    closeSidebar();
    void router.navigate({ to: "/$environmentId/$threadId", params: ref });
  };
  return (
    <li
      data-mess-alert={task.id}
      data-mess-kind={kind}
      className={alertCard(kind === "release_paused" ? "calm" : "critical")}
    >
      <button
        type="button"
        aria-label={`${label}. ${chat ? "Open chat" : "Open in Factory"}`}
        className={cn(openAlert, "flex-1")}
        onClick={() => (chat ? openChat(chat) : openGraph())}
        {...threadIntentHandlers(chat)}
      >
        <span className="flex min-w-0 max-w-full items-start gap-1.5">
          <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
          <span dir="auto" className="line-clamp-2 text-xs font-semibold wrap-anywhere">
            {label}
          </span>
        </span>
        {summary ? (
          <span
            dir="auto"
            className="line-clamp-2 text-2xs wrap-anywhere text-sidebar-muted-foreground"
          >
            {summary}
          </span>
        ) : null}
        {blastRadius ? (
          <span className="line-clamp-1 text-2xs wrap-anywhere text-sidebar-muted-foreground">
            Blast radius: <bdi>{blastRadius}</bdi>
          </span>
        ) : null}
      </button>
      {chat ? (
        <span className="flex shrink-0 items-center pe-1">
          <OpenInFactory onClick={openGraph} />
        </span>
      ) : null}
    </li>
  );
}

/** Mess reports and paused releases. One shows whole, and more fold under a count. */
function MessStrip({ alerts }: { alerts: readonly FleetMessAlert[] }) {
  const [expanded, setExpanded] = useState<boolean>();
  const rows = alerts.map((alert) => <MessAlert key={alert.task.id} alert={alert} />);
  if (alerts.length === 1)
    return (
      <ul data-mess-strip="" aria-label="Factory messes">
        {rows}
      </ul>
    );
  const messes = alerts.filter(({ kind }) => kind === "mess_report").length;
  return (
    <Collapsible
      data-mess-strip=""
      open={expanded ?? alerts.length === 2}
      onOpenChange={setExpanded}
    >
      <CollapsibleTrigger
        className={cn(alertHeader, messes ? alertHeaderTone.loud : alertHeaderTone.calm)}
      >
        <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-start font-semibold">
          {alerts.length} {messes === alerts.length ? "Mess Reports" : "Factory Alerts"}
        </span>
        <ChevronDownIcon
          aria-hidden
          className="size-3.5 shrink-0 transition-transform group-aria-expanded:rotate-180 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <ul className="max-h-[min(40dvh,24rem)] space-y-1 overflow-y-auto overscroll-contain pt-1">
          {rows}
        </ul>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function Override({
  environmentId,
  override,
}: {
  environmentId: EnvironmentId;
  override: FactoryFounderOverride;
}) {
  const canAnswer = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { busy, submit } = useFactoryCommand();
  return (
    <FounderOverrideCard
      override={override}
      busy={busy}
      readOnly={!canAnswer}
      onResolve={(overrideId, decision) =>
        void submit({ environmentId, action: "resolve_override", overrideId, decision })
      }
    />
  );
}

/** Pending founder overrides as one amber row. It opens each request with its answer. */
export function OverridesPill({ count, children }: { count: number; children: React.ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-override-pill=""
            aria-label={`Founder approval needed: ${count} ${count === 1 ? "request" : "requests"}`}
            className="flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md border border-warning/45 bg-warning/12 px-2 text-xs text-warning-foreground outline-none hover:bg-warning/20 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-warning/20"
          />
        }
      >
        <ShieldAlertIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-start font-semibold">
          Founder approval needed
        </span>
        <span className="shrink-0 font-semibold tabular-nums">{count}</span>
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="start" width="lg" aria-label="Founder overrides">
        <ul className="space-y-2">{children}</ul>
      </PopoverPopup>
    </Popover>
  );
}

/**
 * Thread rings and Factory alerts, pinned above the sidebar on every page: each outage until a
 * person dismisses it, each mess or paused release, and any override waiting on the founder.
 * A dismissed outage comes back while one of its chats is open, so that chat always has a row.
 * Renders nothing, and takes no space, while there are none.
 */
const emptyRings: ReadonlyMap<string, string> = new Map();

export function FactoryHud({ activeThreadRef }: { activeThreadRef: ScopedThreadRef | null }) {
  const servers = useAtomValue(focusEnvironment.servers);
  const tasks = useAtomValue(factoryTasksAtom);
  const rings = useAtomValue(environmentThreadShells.ringsAtom);
  // Factory's own incidents replace the emergency tasks. Keep an unmatched active emergency task
  // visible if the open chat belongs to a task no incident in the feed owns yet.
  const incidents = hasFactoryIncidentFeed(servers)
    ? fleetHudIncidents(servers, activeThreadRef)
    : null;
  const emergencies = incidents
    ? fleetUnmatchedActiveEmergencies(servers, activeThreadRef, tasks)
    : fleetHudEmergencies(servers, activeThreadRef, tasks);
  const hasIncidents = Boolean(incidents && (incidents.length > 0 || rings.size > 0));
  const hasEmergencies = emergencies.length > 0 || (!incidents && rings.size > 0);
  const messes = fleetMessReports(servers);
  const overrides = fleetOverrides(servers);
  useWarmLineupThreads(
    [
      ...(incidents ?? []).map(({ incident, environmentId }) =>
        incidentPrimaryChat(incident, environmentId, servers),
      ),
      ...emergencies.map(({ task, environmentId }) =>
        taskPrimaryChat(task, environmentId, servers),
      ),
    ].flatMap((chat) => chat ?? []),
  );
  if (!hasIncidents && !hasEmergencies && !messes.length && !overrides.length) return null;
  return (
    <section
      aria-label="Factory alerts"
      data-factory-hud=""
      data-thread-selection-safe
      className="mx-1 mb-1.5 space-y-1"
    >
      {hasIncidents && incidents ? (
        <Incidents entries={incidents} rings={rings} activeThreadRef={activeThreadRef} />
      ) : null}
      {hasEmergencies ? (
        <Emergencies
          entries={emergencies}
          rings={hasIncidents ? emptyRings : rings}
          activeThreadRef={activeThreadRef}
        />
      ) : null}
      {messes.length ? <MessStrip alerts={messes} /> : null}
      {overrides.length ? (
        <OverridesPill count={overrides.length}>
          {overrides.map(({ environmentId, override, key }) => (
            <li key={key}>
              <Override environmentId={environmentId} override={override} />
            </li>
          ))}
        </OverridesPill>
      ) : null}
    </section>
  );
}
