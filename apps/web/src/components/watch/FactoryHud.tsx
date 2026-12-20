// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import {
  alarmLabel,
  compactAlarmLabel,
  emergencyPhaseLabel,
  emergencySummary,
  fleetEmergencies,
  fleetOverrides,
  taskTurnLabel,
} from "@t3tools/client-runtime/state/factory-board";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type FactoryFounderOverride,
  type FactoryTaskSnapshot,
} from "@t3tools/contracts";
import {
  CheckIcon,
  ChevronDownIcon,
  EllipsisIcon,
  ShieldAlertIcon,
  SirenIcon,
  WorkflowIcon,
} from "lucide-react";
import { useState } from "react";
import { useFactoryCommand } from "../../hooks/useFactoryCommand";
import { useNowSecond } from "../../hooks/useNowSecond";
import { cn } from "../../lib/utils";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentScope } from "../../state/session";
import { FounderOverrideCard } from "../graph/astra/FounderOverrides";
import { RunStateBadge } from "../graph/astra/TaskRun";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { currentTurnChat, factoryTaskSearch } from "./TurnPillBar";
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

/**
 * One emergency on the HUD. It stays until a person dismisses it, whatever the task
 * does, so it shows the alarm and the task's own state side by side: an agent that
 * already called the task done is visible here without clearing the alert.
 */
export function EmergencyPill({
  task,
  canDismiss,
  busy,
  onOpen,
  onOpenGraph,
  onDismiss,
}: {
  task: FactoryTaskSnapshot;
  /** Only a signed-in operator clears an alert. An agent has no way to. */
  canDismiss: boolean;
  busy: boolean;
  /** Opens the chat of the turn working the emergency. */
  onOpen: () => void;
  onOpenGraph?: (() => void) | undefined;
  onDismiss: () => Promise<boolean> | boolean | void;
}) {
  const now = useNowSecond();
  const [menu, setMenu] = useState(false);
  const alarm = alarmLabel(task, now);
  const turn = taskTurnLabel(task);
  const ringing = task.alarmState === "firing";
  const phase = emergencyPhaseLabel(task);
  const calm = !!phase && !ringing;
  return (
    <li
      data-emergency={task.id}
      data-alarm={task.alarmState}
      className={cn(
        "relative flex min-w-0 items-stretch overflow-hidden rounded-md border ps-1",
        "before:absolute before:inset-y-0 before:start-0 before:w-1",
        calm
          ? "border-warning/40 bg-warning/8 text-warning-foreground before:bg-warning"
          : "border-destructive/55 bg-destructive/10 text-destructive-foreground before:bg-destructive",
        ringing && "border-destructive bg-destructive/20",
      )}
    >
      <button
        type="button"
        data-emergency-open=""
        aria-label={`Emergency: ${task.title}. Open its chat`}
        className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 py-1.5 ps-2 pe-1 text-start outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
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
      <Popover open={menu} onOpenChange={setMenu}>
        <PopoverTrigger
          render={
            <button
              type="button"
              data-emergency-menu=""
              aria-label={`Emergency actions for ${task.title}`}
              className="flex w-7 shrink-0 cursor-pointer items-center justify-center outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-foreground/5"
            />
          }
        >
          <EllipsisIcon aria-hidden className="size-4" />
        </PopoverTrigger>
        <PopoverPopup side="bottom" align="start" width="md" aria-label="Emergency actions">
          <div className="space-y-3 text-xs">
            <div className="space-y-1">
              <p dir="auto" className="text-sm leading-snug font-semibold wrap-anywhere">
                {task.title}
              </p>
              <p className="flex flex-wrap items-center gap-1 text-muted-foreground">
                <RunStateBadge task={task} />
                {turn ? <span>{turn}</span> : null}
                {alarm ? <span>· {alarm}</span> : null}
              </p>
            </div>
            <div className="space-y-1.5">
              <Button
                size="sm"
                variant="destructive-outline"
                className="w-full"
                data-emergency-dismiss=""
                aria-describedby={`emergency-dismiss-${task.id}`}
                disabled={busy || !canDismiss}
                onClick={async () => {
                  if ((await onDismiss()) !== false) setMenu(false);
                }}
              >
                <CheckIcon />
                Mitigated / Dismiss
              </Button>
              <p id={`emergency-dismiss-${task.id}`} className="text-muted-foreground">
                Clears alert HUD only; underlying task continues.
              </p>
              {canDismiss ? null : (
                <p className="text-muted-foreground">Sign in as an operator to dismiss it.</p>
              )}
            </div>
            {onOpenGraph ? (
              <Button
                size="sm"
                variant="ghost"
                className="w-full justify-start"
                onClick={() => {
                  setMenu(false);
                  onOpenGraph();
                }}
              >
                <WorkflowIcon />
                Open task in Factory
              </Button>
            ) : null}
          </div>
        </PopoverPopup>
      </Popover>
    </li>
  );
}

function useCloseSidebar() {
  const { isMobile, setOpenMobile } = useSidebarMobile();
  return () => {
    if (isMobile) setOpenMobile(false);
  };
}

function Emergency({
  environmentId,
  task,
}: {
  environmentId: EnvironmentId;
  task: FactoryTaskSnapshot;
}) {
  const router = useRouter();
  const closeSidebar = useCloseSidebar();
  const canDismiss = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { busy, submit } = useFactoryCommand();
  const openGraph = () => {
    closeSidebar();
    void router.navigate({ to: "/graph", search: factoryTaskSearch(environmentId, task.id) });
  };
  return (
    <EmergencyPill
      task={task}
      canDismiss={canDismiss}
      busy={busy}
      onOpen={() => {
        const ref = currentTurnChat(task, environmentId);
        // Before the first turn has a chat, the task itself is the nearest thing to open.
        if (!ref) return openGraph();
        closeSidebar();
        void router.navigate({ to: "/$environmentId/$threadId", params: ref });
      }}
      onOpenGraph={openGraph}
      onDismiss={() => submit({ environmentId, action: "dismiss_emergency", taskId: task.id })}
    />
  );
}

function Countdown({ task }: { task: FactoryTaskSnapshot }) {
  const now = useNowSecond();
  return (
    <span aria-label={alarmLabel(task, now) ?? undefined}>{compactAlarmLabel(task, now)}</span>
  );
}

function Emergencies({ entries }: { entries: ReturnType<typeof fleetEmergencies> }) {
  const [expanded, setExpanded] = useState<boolean>();
  const { calm, alarm, phase } = emergencySummary(entries);
  return (
    <Collapsible open={expanded ?? entries.length === 1} onOpenChange={setExpanded}>
      <CollapsibleTrigger
        className={cn(
          "group flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md border px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          calm
            ? "border-warning/35 bg-warning/10 text-warning-foreground hover:bg-warning/15"
            : "border-destructive/35 bg-destructive/10 text-destructive-foreground hover:bg-destructive/15",
        )}
      >
        <span
          aria-hidden
          className={cn("size-1.5 shrink-0 rounded-full", calm ? "bg-warning" : "bg-destructive")}
        />
        <span className="min-w-0 flex-1 truncate text-start font-semibold">
          {entries.length} {entries.length === 1 ? "Emergency" : "Emergencies"}
        </span>
        {alarm || phase ? (
          <span className={cn(chip, "bg-background/60")}>
            {alarm ? <Countdown task={alarm} /> : phase}
          </span>
        ) : null}
        <ChevronDownIcon
          aria-hidden
          className="size-3.5 shrink-0 transition-transform group-aria-expanded:rotate-180 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <ul className="max-h-[min(40dvh,24rem)] space-y-1 overflow-y-auto overscroll-contain pt-1">
          {entries.map(({ environmentId, task }) => (
            <Emergency key={task.id} environmentId={environmentId} task={task} />
          ))}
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
 * The Factory's alerts, pinned above the sidebar on every page: each emergency until a
 * person dismisses it, and any override waiting on the founder. Renders nothing, and
 * takes no space, while there are none.
 */
export function FactoryHud() {
  const servers = useAtomValue(focusEnvironment.servers);
  const emergencies = fleetEmergencies(servers);
  const overrides = fleetOverrides(servers);
  if (!emergencies.length && !overrides.length) return null;
  return (
    <section
      aria-label="Factory alerts"
      data-factory-hud=""
      data-thread-selection-safe
      className="mx-1 mb-1.5 space-y-1"
    >
      {emergencies.length ? <Emergencies entries={emergencies} /> : null}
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
