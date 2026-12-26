// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import {
  alarmLabel,
  compactAlarmLabel,
  emergencyPhaseLabel,
  emergencySummary,
  fleetEmergencies,
  fleetOverrides,
  taskTurnLabel,
} from "@t3tools/client-runtime/state/factory-board";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type FactoryFounderOverride, type FactoryTaskSnapshot } from "@t3tools/contracts/factory";
import { useGT } from "gt-react";
import {
  BellOffIcon,
  CheckIcon,
  ChevronDownIcon,
  ShieldAlertIcon,
  SirenIcon,
  WorkflowIcon,
} from "lucide-react";
import { useState } from "react";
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
  /** Opens the chat of the turn working the emergency. */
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
        aria-label={`Emergency: ${task.title}. Open its chat`}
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
        {onOpenGraph ? (
          <SharedTooltipTrigger
            label="Open task in Factory"
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="Open task in Factory"
                onClick={onOpenGraph}
              >
                <WorkflowIcon aria-hidden />
              </Button>
            }
          />
        ) : null}
      </div>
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
        const ref = ringKeys[0]
          ? parseThreadKey(ringKeys[0])
          : currentTurnChat(task, environmentId);
        // Before the first turn has a chat, the task itself is the nearest thing to open.
        if (!ref) return openGraph();
        closeSidebar();
        void router.navigate({ to: "/$environmentId/$threadId", params: ref });
      }}
      onOpenGraph={openGraph}
      onDismiss={() => dismissEmergency(task.id)}
    />
  );
}

function Countdown({ task }: { task: FactoryTaskSnapshot }) {
  const now = useNowSecond();
  return (
    <span aria-label={alarmLabel(task, now) ?? undefined}>{compactAlarmLabel(task, now)}</span>
  );
}

type FactoryEmergencies = ReturnType<typeof fleetEmergencies>;

// A task can reuse a chat across turns or have several different chats ringing at once.
function groupRings(entries: FactoryEmergencies, rings: ReadonlyMap<string, string>) {
  const standalone = new Set(rings.keys());
  const tasks = entries.map(({ environmentId, task }) => {
    const ringKeys: string[] = [];
    if (standalone.size) {
      for (const turn of [task.activeAgent, ...(task.turns ?? [])]) {
        if (!turn?.threadId) continue;
        const key = threadKey({
          environmentId: turn.environmentId ?? environmentId,
          threadId: turn.threadId,
        });
        if (standalone.delete(key)) ringKeys.push(key);
      }
    }
    return { environmentId, task, ringKeys };
  });
  return { tasks, standalone: [...standalone] };
}

function Emergencies({
  entries,
  rings,
}: {
  entries: FactoryEmergencies;
  rings: ReadonlyMap<string, string>;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState<boolean>();
  const { tasks, standalone } = groupRings(entries, rings);
  const count = entries.length + standalone.length;
  const summary = emergencySummary(entries);
  const calm = !rings.size && summary.calm;
  const alarm = rings.size ? null : summary.alarm;
  const phase = rings.size ? gt`Ringing` : summary.phase;
  return (
    <Collapsible open={expanded ?? count === 1} onOpenChange={setExpanded}>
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
          {count} {count === 1 ? "Emergency" : "Emergencies"}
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
          {standalone.map((key) => (
            <li key={key} className={emergencyRow(false, true)}>
              <RingingThread ringKey={key} />
            </li>
          ))}
          {tasks.map(({ environmentId, task, ringKeys }) => (
            <Emergency
              key={task.id}
              environmentId={environmentId}
              task={task}
              ringKeys={ringKeys}
            />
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
 * Thread rings and Factory alerts, pinned above the sidebar on every page: each emergency until a
 * person dismisses it, and any override waiting on the founder. Renders nothing, and
 * takes no space, while there are none.
 */
export function FactoryHud() {
  const servers = useAtomValue(focusEnvironment.servers);
  const rings = useAtomValue(environmentThreadShells.ringsAtom);
  const emergencies = fleetEmergencies(servers);
  const overrides = fleetOverrides(servers);
  const hasEmergencies = emergencies.length > 0 || rings.size > 0;
  if (!hasEmergencies && !overrides.length) return null;
  return (
    <section
      aria-label="Factory alerts"
      data-factory-hud=""
      data-thread-selection-safe
      className="mx-1 mb-1.5 space-y-1"
    >
      {hasEmergencies ? <Emergencies entries={emergencies} rings={rings} /> : null}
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
