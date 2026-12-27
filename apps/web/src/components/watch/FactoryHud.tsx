// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { parseThreadKey } from "@t3tools/client-runtime/state/entities";
import {
  alarmLabel,
  compactAlarmLabel,
  emergencyPhaseLabel,
  emergencySummary,
  fleetEmergencies,
  fleetIncidents,
  fleetMessReports,
  fleetOverrides,
  groupRings,
  hasFactoryIncidentFeed,
  incidentAlarmLabel,
  incidentAlarmTarget,
  incidentFixStageLabel,
  incidentIsCalm,
  incidentStatusLabel,
  incidentSummary,
  incidentThreadKeys,
  taskThreadKeys,
  taskTurnLabel,
  turnThread,
  type FleetIncident,
  type FleetMessAlert,
} from "@t3tools/client-runtime/state/factory-board";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { landmark } from "@t3tools/client-runtime/state/task-graph";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type FactoryFounderOverride,
  type FactoryIncident,
  type FactoryIncidentFix,
  type FactoryTaskSnapshot,
} from "@t3tools/contracts/factory";
import { useGT } from "gt-react";
import {
  BellOffIcon,
  CheckIcon,
  ChevronDownIcon,
  ShieldAlertIcon,
  SirenIcon,
  TriangleAlertIcon,
  WorkflowIcon,
  WrenchIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { useFactoryCommand } from "../../hooks/useFactoryCommand";
import { useNowSecond } from "../../hooks/useNowSecond";
import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentScope } from "../../state/session";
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
import { IncidentFacts, useIncidentLinks } from "./IncidentParts";
import { openIncidentCommand } from "./navigation";
import { factoryTaskSearch } from "./TurnPillBar";
import { useSidebarMobile } from "../ui/sidebar";

const chip =
  "inline-flex h-4.5 shrink-0 items-center rounded-full px-1.5 text-2xs leading-none font-semibold whitespace-nowrap tabular-nums";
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

const openEmergency =
  "flex min-w-0 flex-1 cursor-pointer flex-col gap-1 py-1.5 ps-2 pe-1 text-start outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

function emergencyRow(calm: boolean, ringing: boolean) {
  return cn(
    "relative flex min-w-0 flex-wrap items-stretch overflow-hidden rounded-md border ps-1",
    "before:absolute before:inset-y-0 before:start-0 before:w-1",
    calm
      ? "border-warning/40 bg-warning/8 text-warning-foreground before:bg-warning"
      : "border-destructive/55 bg-destructive/10 text-destructive-foreground before:bg-destructive",
    ringing && "border-destructive bg-destructive/20",
  );
}

function OpenInFactory({ onClick }: { onClick: () => void }) {
  return (
    <SharedTooltipTrigger
      label="Open task in Factory"
      render={
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="Open task in Factory"
          onClick={onClick}
        >
          <WorkflowIcon aria-hidden />
        </Button>
      }
    />
  );
}

/** Dismiss, then Factory, stacked at the end of an alert. */
function AlertActions({
  canDismiss,
  busy,
  onOpenGraph,
  onDismiss,
}: {
  canDismiss: boolean;
  busy: boolean;
  onOpenGraph?: (() => void) | undefined;
  onDismiss: () => Promise<boolean> | boolean | void;
}) {
  return (
    <div className="flex shrink-0 flex-col justify-center gap-0.5 pe-1">
      <SharedTooltipTrigger
        label="Mitigated / Dismiss (clears alert HUD only; task continues)"
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            data-emergency-dismiss=""
            aria-label="Mitigated / Dismiss"
            disabled={busy || !canDismiss}
            onClick={() => void onDismiss()}
          >
            <CheckIcon aria-hidden />
          </Button>
        }
      />
      {onOpenGraph ? <OpenInFactory onClick={onOpenGraph} /> : null}
    </div>
  );
}

/**
 * One emergency on the HUD. It stays until a person dismisses it, whatever the task
 * does, so it shows the alarm and the task's own state side by side: an agent that
 * already called the task done is visible here without clearing the alert.
 */
export function EmergencyPill({
  task,
  ringKeys = [],
  canDismiss,
  busy,
  onOpen,
  onOpenGraph,
  onDismiss,
}: {
  task: FactoryTaskSnapshot;
  ringKeys?: readonly string[];
  /** Only a signed-in operator clears an alert. An agent has no way to. */
  canDismiss: boolean;
  busy: boolean;
  /** Opens the emergency's incident command page. */
  onOpen: () => void;
  onOpenGraph?: (() => void) | undefined;
  onDismiss: () => Promise<boolean> | boolean | void;
}) {
  const now = useNowSecond();
  const alarm = alarmLabel(task, now);
  const turn = taskTurnLabel(task);
  const ringing = ringKeys.length > 0 || task.alarmState === "firing";
  const phase = emergencyPhaseLabel(task);
  const calm = !!phase && !ringing;
  return (
    <li
      data-emergency={task.id}
      data-alarm={task.alarmState}
      className={emergencyRow(calm, ringing)}
    >
      <button
        type="button"
        data-emergency-open=""
        aria-label={`Emergency: ${task.title}. Open incident command`}
        className={openEmergency}
        onClick={onOpen}
      >
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
          <SirenIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="text-2xs font-bold tracking-wide uppercase">{phase ?? "Emergency"}</span>
          {alarm ? (
            <span data-alarm-status="" className={cn(chip, "ms-auto", alarmTone[task.alarmState])}>
              {alarm}
            </span>
          ) : null}
        </span>
        <bdi className="line-clamp-2 text-xs font-semibold wrap-anywhere text-sidebar-foreground">
          {task.title}
        </bdi>
        <span className="flex min-w-0 flex-wrap items-center gap-1 text-2xs text-sidebar-muted-foreground">
          <RunStateBadge task={task} />
          {turn ? <span data-emergency-turn="">{turn}</span> : null}
        </span>
      </button>
      <AlertActions
        canDismiss={canDismiss}
        busy={busy}
        onOpenGraph={onOpenGraph}
        onDismiss={onDismiss}
      />
      {ringKeys.map((key) => (
        <RingingThread key={key} ringKey={key} taskTitle={task.title} />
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
  const silence = async () => {
    const result = await updateMetadata({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, silenceRingAt: ring.triggeredAt },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      toastManager.add({ type: "error", title: gt`Couldn’t silence thread` });
  };
  return (
    <div data-thread-ringing={ring.triggeredAt} className="flex w-full min-w-0 items-center pe-1">
      <button
        type="button"
        className={openEmergency}
        onClick={() => {
          closeSidebar();
          void router.navigate({ to: "/$environmentId/$threadId", params: ref });
        }}
      >
        <span className="flex min-w-0 max-w-full items-center gap-1.5 text-2xs">
          <SirenIcon aria-hidden className="size-3.5 shrink-0" />
          <span className={cn(chip, alarmTone.firing)}>{gt`Ringing`}</span>
          {label ? <bdi className="truncate">{label}</bdi> : null}
        </span>
        {thread.title !== taskTitle ? (
          <bdi className="line-clamp-2 text-xs font-semibold wrap-anywhere text-sidebar-foreground">
            {thread.title}
          </bdi>
        ) : null}
        {ring.reason ? <bdi className="text-2xs wrap-anywhere">{ring.reason}</bdi> : null}
      </button>
      <SharedTooltipTrigger
        label={gt`Silence`}
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Silence`}
            disabled={!canOperate}
            onClick={() => void silence()}
          >
            <BellOffIcon aria-hidden />
          </Button>
        }
      />
    </div>
  );
}

function Emergency({
  environmentId,
  task,
  ringKeys,
}: {
  environmentId: EnvironmentId;
  task: FactoryTaskSnapshot;
  ringKeys: readonly string[];
}) {
  const router = useRouter();
  const closeSidebar = useCloseSidebar();
  const canDismiss = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { busy, dismissEmergency } = useGraphCommands(environmentId, !canDismiss);
  const openGraph = () => {
    closeSidebar();
    void router.navigate({ to: "/graph", search: factoryTaskSearch(environmentId, task.id) });
  };
  return (
    <EmergencyPill
      task={task}
      ringKeys={ringKeys}
      canDismiss={canDismiss}
      busy={busy}
      onOpen={() => {
        closeSidebar();
        void openIncidentCommand(router, task.id);
      }}
      onOpenGraph={openGraph}
      onDismiss={() => dismissEmergency(task.id)}
    />
  );
}

/** The fix Factory is pushing now, on its own row so it opens its own chat. */
function ActiveFix({ fix, onOpen }: { fix: FactoryIncidentFix; onOpen: () => void }) {
  const stage = incidentFixStageLabel(fix.stage);
  const number = fix.delivery?.prNumber;
  return (
    <button
      type="button"
      data-incident-fix={fix.stage}
      aria-label={`Fix: ${fix.title}. ${stage}. Open it`}
      className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 border-t border-current/15 py-1.5 ps-2 pe-2 text-start text-2xs outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      onClick={onOpen}
    >
      <WrenchIcon aria-hidden className="size-3 shrink-0" />
      <span className="shrink-0 font-semibold">Fix · {stage}</span>
      <span className="min-w-0 flex-1 truncate text-sidebar-muted-foreground">
        {number ? <span className="tabular-nums">#{number} </span> : null}
        <bdi>{fix.title}</bdi>
      </span>
    </button>
  );
}

function IncidentAlarm({ incident }: { incident: FactoryIncident }) {
  const label = incidentAlarmLabel(incident, useNowSecond());
  return label ? (
    <span data-alarm-status="" className={cn(chip, "ms-auto", alarmTone[incident.alarmState])}>
      {label}
    </span>
  ) : null;
}

/**
 * One outage on the HUD, with every fire Factory folded into it. A ring from any of its
 * chats sits inside the card, so one outage never takes two rows.
 */
function Incident({ entry, ringKeys }: { entry: FleetIncident; ringKeys: readonly string[] }) {
  const { environmentId, incident } = entry;
  const closeSidebar = useCloseSidebar();
  const canDismiss = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { busy, dismissEmergency } = useGraphCommands(environmentId, !canDismiss);
  const { fix, openFactory, openFix, openRoom } = useIncidentLinks(entry, closeSidebar);
  const ringing = ringKeys.length > 0 || incident.alarmState === "firing";
  return (
    <li
      data-incident={incident.id}
      data-incident-status={incident.status}
      data-alarm={incident.alarmState}
      className={emergencyRow(incidentIsCalm(incident) && !ringing, ringing)}
    >
      <button
        type="button"
        data-incident-open=""
        aria-label={`Emergency: ${incident.title}. Open incident command`}
        className={openEmergency}
        onClick={openRoom}
      >
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
          <SirenIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="text-2xs font-bold tracking-wide uppercase">
            {incidentStatusLabel(incident.status)}
          </span>
          <IncidentAlarm incident={incident} />
        </span>
        <bdi className="line-clamp-2 text-xs font-semibold wrap-anywhere text-sidebar-foreground">
          {incident.title}
        </bdi>
        <span className="flex min-w-0 flex-wrap items-center gap-1 text-2xs text-sidebar-muted-foreground">
          <IncidentFacts incident={incident} />
        </span>
      </button>
      <AlertActions
        canDismiss={canDismiss}
        busy={busy}
        onOpenGraph={openFactory}
        onDismiss={() => dismissEmergency(incident.id)}
      />
      {fix ? <ActiveFix fix={fix} onOpen={openFix} /> : null}
      {ringKeys.map((key) => (
        <RingingThread key={key} ringKey={key} taskTitle={incident.title} />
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

type FactoryEmergencies = ReturnType<typeof fleetEmergencies>;

function AlertGroup({
  count,
  summary,
  standalone,
  ringing,
  children,
}: {
  count: number;
  /** What the alerts say together. A ringing chat speaks over it. */
  summary: { calm: boolean; alarm: Alarm | undefined; label: string | null };
  /** Ringing chats that belong to no alert. */
  standalone: readonly string[];
  ringing: boolean;
  children: ReactNode;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState<boolean>();
  const calm = !ringing && summary.calm;
  const alarm = ringing ? undefined : summary.alarm;
  const label = ringing ? gt`Ringing` : summary.label;
  return (
    <Collapsible open={expanded ?? count === 1} onOpenChange={setExpanded}>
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
          <span className={cn(chip, "bg-background/60")}>
            {alarm ? <Countdown alarm={alarm} /> : label}
          </span>
        ) : null}
        <ChevronDownIcon
          aria-hidden
          className="size-3.5 shrink-0 transition-transform group-aria-expanded:rotate-180 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <ul className="max-h-[min(40dvh,24rem)] space-y-1 overflow-y-auto overscroll-contain pt-1">
          {standalone.map((key) => (
            <li key={key} className={emergencyRow(false, true)}>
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
}: {
  entries: FactoryEmergencies;
  rings: ReadonlyMap<string, string>;
}) {
  const { alerts, standalone } = groupRings(entries, rings, taskThreadKeys);
  const { calm, alarm, phase } = emergencySummary(entries);
  return (
    <AlertGroup
      count={entries.length + standalone.length}
      summary={{ calm, alarm, label: phase }}
      standalone={standalone}
      ringing={rings.size > 0}
    >
      {alerts.map(({ entry, ringKeys }) => (
        <Emergency key={entry.task.id} {...entry} ringKeys={ringKeys} />
      ))}
    </AlertGroup>
  );
}

function Incidents({
  entries,
  rings,
}: {
  entries: readonly FleetIncident[];
  rings: ReadonlyMap<string, string>;
}) {
  const { alerts, standalone } = groupRings(entries, rings, ({ environmentId, incident }) =>
    incidentThreadKeys(incident, environmentId),
  );
  const { calm, alarm, statusLabel } = incidentSummary(entries);
  return (
    <AlertGroup
      count={entries.length + standalone.length}
      summary={{ calm, alarm: alarm && incidentAlarmTarget(alarm), label: statusLabel }}
      standalone={standalone}
      ringing={rings.size > 0}
    >
      {alerts.map(({ entry, ringKeys }) => (
        <Incident key={entry.incident.id} entry={entry} ringKeys={ringKeys} />
      ))}
    </AlertGroup>
  );
}

const messName: Record<FleetMessAlert["kind"], string> = {
  mess_report: "Mess Report",
  release_paused: "Release Paused",
};

/** One mess. It opens the chat that raised it, or the task itself before it has a chat. */
function MessAlert({ alert }: { alert: FleetMessAlert }) {
  const { environmentId, task, kind, summary, blastRadius } = alert;
  const router = useRouter();
  const closeSidebar = useCloseSidebar();
  const chat = turnThread(task, environmentId);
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
      className={emergencyRow(kind === "release_paused", false)}
    >
      <button
        type="button"
        aria-label={`${label}. ${chat ? "Open chat" : "Open in Factory"}`}
        className={openEmergency}
        onClick={() => (chat ? openChat(chat) : openGraph())}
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
 * Renders nothing, and takes no space, while there are none.
 */
export function FactoryHud() {
  const servers = useAtomValue(focusEnvironment.servers);
  const rings = useAtomValue(environmentThreadShells.ringsAtom);
  // Factory's own incidents replace the emergency tasks. Mixing the two would list a fire twice.
  const incidents = hasFactoryIncidentFeed(servers) ? fleetIncidents(servers) : null;
  const emergencies = incidents ? [] : fleetEmergencies(servers);
  const messes = fleetMessReports(servers);
  const overrides = fleetOverrides(servers);
  const hasEmergencies = (incidents ?? emergencies).length > 0 || rings.size > 0;
  if (!hasEmergencies && !messes.length && !overrides.length) return null;
  return (
    <section
      aria-label="Factory alerts"
      data-factory-hud=""
      data-thread-selection-safe
      className="mx-1 mb-1.5 space-y-1"
    >
      {!hasEmergencies ? null : incidents ? (
        <Incidents entries={incidents} rings={rings} />
      ) : (
        <Emergencies entries={emergencies} rings={rings} />
      )}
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
