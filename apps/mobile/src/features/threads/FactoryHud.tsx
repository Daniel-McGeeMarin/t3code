// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { parseThreadKey } from "@t3tools/client-runtime/state/entities";
import {
  alarmLabel,
  cleanEmergencyTitle,
  compactAlarmLabel,
  fleetHudEmergencies,
  fleetHudIncidents,
  fleetMessReports,
  fleetOverrides,
  fleetUnmatchedActiveEmergencies,
  groupRings,
  hasFactoryIncidentFeed,
  incidentAlarmTarget,
  incidentHasActiveThread,
  incidentLeadFixMeta,
  incidentLivePhase,
  incidentThreadKeys,
  overrideMutations,
  taskEmergencyChildChats,
  taskEmergencyHasActiveThread,
  taskEmergencyLivePhase,
  taskPrimaryChat,
  taskThreadKeys,
  latestWorkChat,
  incidentPrimaryChat,
  summarizeHudEmergencyGroup,
  summarizeHudIncidentGroup,
  type EmergencyPhaseBadge,
  type FleetHudEmergency,
  type FleetHudIncident,
  type FleetMessAlert,
  type HudGroupSummary,
  type IncidentChildChat,
} from "@t3tools/client-runtime/state/factory-board";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { landmark } from "@t3tools/client-runtime/state/task-graph";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { FactoryAlarmState, FactoryFounderOverride } from "@t3tools/contracts/factory";
import { useGT } from "gt-react-native";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { cn } from "../../lib/cn";
import { useQuietThreadShell } from "../../state/entities";
import { focusEnvironment } from "../../state/focus";
import { environmentIdentitiesAtom } from "../../state/presentation";
import { useEnvironmentScope } from "../../state/session";
import { useWarmLineupThreads, warmWarRoom } from "../../state/threadPrefetch";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AllIncidentCustomers,
  CurrentChatPill,
  emergencySurface,
  EmergencyPhasePill,
  EmergencyRolePill,
  IncidentChild,
  IncidentCustomers,
  IncidentFacts,
  useIncidentLinks,
} from "./IncidentParts";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { TurnProgress } from "./FactoryTurns";
import { useEmergencyThreadDisplay } from "./useEmergencyThreadTitle";
import { useFactoryAction } from "./useFactoryAction";
import { factoryTasksAtom } from "./useFactoryManager";
import { useVisibleSecondClock } from "./use-visible-second-clock";

type AlarmTarget = Parameters<typeof alarmLabel>[0];

const alarmPill: Record<FactoryAlarmState, string> = {
  none: "",
  armed: "bg-danger-foreground/15 text-danger-foreground",
  firing: "bg-danger-foreground text-screen",
  cancelled: "bg-secondary text-foreground-muted",
  acked: "bg-secondary text-foreground-muted",
};

function Alarm({ task }: { task: AlarmTarget }) {
  const state = task.alarmState ?? "none";
  const now = useVisibleSecondClock(state === "armed");
  const label = state === "firing" ? "Ringing" : alarmLabel(task, now);
  return label ? (
    <Text
      className={cn(
        "overflow-hidden rounded-full px-2 py-0.5 text-xs font-t3-bold tabular-nums",
        alarmPill[state],
      )}
    >
      {label}
    </Text>
  ) : null;
}

function DismissAlert({
  environmentId,
  taskId,
  title,
}: {
  environmentId: EnvironmentId;
  taskId: string;
  title: string;
}) {
  const gt = useGT();
  const { busy, readOnly, submit } = useFactoryAction(environmentId);
  if (readOnly) return null;
  return (
    <Button
      label={gt`Dismiss`}
      tone="secondary"
      size="compact"
      loading={busy}
      accessibilityLabel={gt`Dismiss alert for ${{ title }}`}
      onPress={() =>
        Dialog.confirm({
          title: gt`Dismiss this emergency alert?`,
          message: gt`This clears the alert only. The task keeps its current state.`,
          confirmText: gt`Dismiss`,
          onConfirm: () => void submit({ environmentId, action: "dismiss_emergency", taskId }),
        })
      }
    />
  );
}

/** Returns a dismissed emergency, listed only while its chat is open, to the HUD. */
function RepinAlert({
  environmentId,
  taskId,
  title,
}: {
  environmentId: EnvironmentId;
  taskId: string;
  title: string;
}) {
  const { busy, readOnly, submit } = useFactoryAction(environmentId);
  return (
    <Button
      label="Pin to HUD"
      icon="pin"
      size="compact"
      loading={busy}
      disabled={readOnly}
      accessibilityLabel={`Pin ${title} to the Emergency HUD`}
      onPress={() =>
        void submit({ environmentId, action: "dismiss_emergency", taskId, dismissed: false })
      }
    />
  );
}

function RingingThread({
  ringKey,
  taskTitle,
  close,
}: {
  ringKey: string;
  taskTitle?: string;
  close: () => void;
}) {
  const gt = useGT();
  const ref = parseThreadKey(ringKey);
  const thread = useQuietThreadShell(ref);
  const openChat = useOpenLinkedThread();
  const environment = useAtomValue(environmentIdentitiesAtom, (environments) =>
    environments.length > 1
      ? environments.find(({ environmentId }) => environmentId === ref.environmentId)?.label
      : undefined,
  );
  const canOperate = useEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope);
  const updateMetadata = useAtomCommand(threadEnvironment.updateMetadata, { reportFailure: false });
  const ring = thread?.ring;
  if (!ring) return null;
  const title = taskTitle === undefined ? thread.title : cleanEmergencyTitle(thread.title);
  return (
    <View className="flex-row items-center gap-2 rounded-xl bg-danger-foreground/10 px-2 py-1">
      <Pressable
        accessibilityRole="button"
        accessibilityHint={gt`Open chat`}
        className="min-h-[44px] min-w-0 flex-1 justify-center gap-0.5 active:opacity-60"
        onPress={() => {
          close();
          openChat(ref);
        }}
      >
        <View className="flex-row items-center gap-1">
          <SymbolView name="bell.badge" size={14} tintColorClassName="accent-danger-foreground" />
          <Text className="text-xs font-t3-bold text-danger-foreground">{gt`Ringing`}</Text>
          {environment ? (
            <Text numberOfLines={1} className="min-w-0 shrink text-xs text-foreground-muted">
              {environment}
            </Text>
          ) : null}
        </View>
        {title !== taskTitle ? (
          <Text numberOfLines={2} className="text-sm font-t3-medium">
            {title}
          </Text>
        ) : null}
        {ring.reason ? <Text className="text-xs">{ring.reason}</Text> : null}
      </Pressable>
      <Button
        label={gt`Silence`}
        size="compact"
        disabled={!canOperate}
        onPress={async () => {
          const result = await updateMetadata({
            environmentId: ref.environmentId,
            input: { threadId: ref.threadId, silenceRingAt: ring.triggeredAt },
          });
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
            Dialog.alert(gt`Couldn’t silence thread`);
        }}
      />
    </View>
  );
}

/** Scrolls an open group to a row, by the row's distance from the top of the list. */
const RevealRowContext = createContext<(y: number) => void>(() => {});

/** Where a card and its rows sit, and whether the open chat's row still has to be shown. */
interface CardLayout {
  pending: boolean;
  cardY: number | null;
  readonly childYs: Map<string, number>;
}

/**
 * Called when a chat opens and when a row is laid out, as either can come last. It scrolls once
 * per opening, so a later relayout never pulls the list away from where a person left it.
 */
function revealOpenRow(layout: CardLayout, openChild: string | null, reveal: (y: number) => void) {
  const rowY = openChild === null ? 0 : layout.childYs.get(openChild);
  if (!layout.pending || layout.cardY === null || rowY === undefined) return;
  layout.pending = false;
  reveal(layout.cardY + rowY);
}

const sameChat = (a: ScopedThreadRef | null, b: ScopedThreadRef | null) =>
  a !== null && b !== null && scopedThreadKey(a) === scopedThreadKey(b);

/**
 * One emergency at a glance. The card itself opens the chat working on it, the rows under it
 * open the chats beside that one, and the War Room is always its own button.
 */
function EmergencyCard({
  environmentId,
  taskId,
  title,
  roleLabel,
  isActive,
  pinned,
  badge,
  alarm,
  hasChat,
  ringKeys,
  facts,
  details,
  childChats,
  childrenAreTurns = false,
  onOpen,
  onOpenChild,
  onOpenRoom,
  onOpenFactory,
  close,
}: {
  environmentId: EnvironmentId;
  taskId: string;
  title: string;
  /** The agent whose chat the card opens. */
  roleLabel: string | undefined;
  /** That chat is the one open now. */
  isActive: boolean;
  /** False for a dismissed emergency, listed only while one of its chats is open. */
  pinned: boolean;
  badge: EmergencyPhaseBadge;
  alarm: AlarmTarget;
  hasChat: boolean;
  ringKeys: readonly string[];
  facts: ReactNode;
  /** What opens in place under the facts, outside the card's own press target. */
  details?: ReactNode;
  childChats: readonly IncidentChildChat[];
  childrenAreTurns?: boolean;
  onOpen: () => void;
  onOpenChild: (child: IncidentChildChat) => void;
  onOpenRoom: () => void;
  onOpenFactory: () => void;
  close: () => void;
}) {
  const reveal = useContext(RevealRowContext);
  const openChild = childChats.find((child) => child.isCurrent)?.key ?? null;
  const layout = useRef<CardLayout>({ pending: false, cardY: null, childYs: new Map() });
  const openRow = isActive ? taskId : openChild;
  const onOpenRowChange = useEffectEvent((row: string | null) => {
    layout.current.pending = row !== null;
    revealOpenRow(layout.current, openChild, reveal);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the native list to the open chat's row when the group expands or that chat opens
  useEffect(() => {
    onOpenRowChange(openRow);
  }, [openRow]);
  return (
    <View
      onLayout={({ nativeEvent }) => {
        layout.current.cardY = nativeEvent.layout.y;
        revealOpenRow(layout.current, openChild, reveal);
      }}
      className={cn(
        "gap-1 px-3 py-2",
        emergencySurface(badge, ringKeys.length > 0 || alarm.alarmState === "firing"),
        isActive && "border-primary",
      )}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: isActive }}
        accessibilityHint={hasChat ? "Opens the chat working on it" : "Opens the War Room"}
        className="min-h-[44px] gap-1.5 active:opacity-60"
        onPress={() => {
          close();
          onOpen();
        }}
      >
        <View className="flex-row items-center gap-2">
          <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
            <EmergencyPhasePill badge={badge} />
            <Alarm task={alarm} />
            {pinned ? null : <EmergencyRolePill label="Dismissed" />}
            {roleLabel ? <EmergencyRolePill label={roleLabel} /> : null}
          </View>
          {isActive ? (
            <CurrentChatPill />
          ) : hasChat ? (
            <SymbolView name="bubble.left" size={14} tintColorClassName="accent-foreground-muted" />
          ) : null}
          <SymbolView name="chevron.right" size={14} tintColorClassName="accent-foreground-muted" />
        </View>
        <Text numberOfLines={2} className="text-sm font-t3-bold text-foreground">
          {title}
        </Text>
        {facts}
      </Pressable>
      {details}
      {childChats.map((child) => (
        <IncidentChild
          key={child.key}
          child={child}
          turn={childrenAreTurns}
          onPress={() => {
            close();
            onOpenChild(child);
          }}
          onLayout={({ nativeEvent }) => {
            layout.current.childYs.set(child.key, nativeEvent.layout.y);
            revealOpenRow(layout.current, openChild, reveal);
          }}
        />
      ))}
      {ringKeys.map((key) => (
        <RingingThread key={key} ringKey={key} taskTitle={title} close={close} />
      ))}
      <View className="flex-row flex-wrap items-center gap-2">
        <View onTouchStart={warmWarRoom}>
          <Button
            label="War Room"
            icon="exclamationmark.shield"
            size="compact"
            accessibilityLabel={`Open the War Room for ${title}`}
            onPress={() => {
              close();
              onOpenRoom();
            }}
          />
        </View>
        <Button
          label="Factory"
          icon="point.3.connected.trianglepath.dotted"
          size="compact"
          accessibilityLabel={`Open ${title} in Factory`}
          onPress={() => {
            close();
            onOpenFactory();
          }}
        />
        {pinned ? (
          <DismissAlert environmentId={environmentId} taskId={taskId} title={title} />
        ) : (
          <RepinAlert environmentId={environmentId} taskId={taskId} title={title} />
        )}
      </View>
    </View>
  );
}

function Emergency({
  entry,
  activeThreadRef,
  ringKeys,
  close,
}: {
  entry: FleetHudEmergency;
  activeThreadRef: ScopedThreadRef | null;
  ringKeys: readonly string[];
  close: () => void;
}) {
  const { environmentId, task } = entry;
  const navigation = useNavigation();
  const openThread = useOpenLinkedThread();
  const servers = useAtomValue(focusEnvironment.servers);
  const chat = taskPrimaryChat(task, environmentId, servers);
  const display = useEmergencyThreadDisplay(chat);
  const openRoom = () => navigation.navigate("CustomerWatch", { incidentId: task.id });
  const openTask = (nodeId: string) =>
    navigation.navigate("TaskGraph", { environmentId, nodeId, explicit: true });
  return (
    <EmergencyCard
      environmentId={environmentId}
      taskId={task.id}
      title={cleanEmergencyTitle(task.title)}
      roleLabel={display?.roleLabel}
      isActive={sameChat(chat, activeThreadRef)}
      pinned={entry.pinned}
      badge={taskEmergencyLivePhase(task)}
      alarm={task}
      hasChat={!!chat}
      ringKeys={ringKeys}
      facts={<TurnProgress task={task} />}
      childChats={taskEmergencyChildChats(entry, activeThreadRef, servers)}
      childrenAreTurns
      onOpen={() => (chat ? openThread(chat) : openRoom())}
      onOpenChild={({ ref, taskId }) => (ref ? openThread(ref) : openTask(taskId))}
      onOpenRoom={openRoom}
      onOpenFactory={() => openTask(task.id)}
      close={close}
    />
  );
}

/** One outage, with every fire Factory folded into it. */
function Incident({
  entry,
  activeThreadRef,
  ringKeys,
  close,
}: {
  entry: FleetHudIncident;
  activeThreadRef: ScopedThreadRef | null;
  ringKeys: readonly string[];
  close: () => void;
}) {
  const { environmentId, incident } = entry;
  const servers = useAtomValue(focusEnvironment.servers);
  const { chat, childChats, openChat, openChildChat, openFactory, openRoom } = useIncidentLinks(
    entry,
    activeThreadRef,
  );
  const display = useEmergencyThreadDisplay(chat);
  const leadFix = incidentLeadFixMeta(incident, environmentId, servers);
  return (
    <EmergencyCard
      environmentId={environmentId}
      taskId={incident.id}
      title={cleanEmergencyTitle(incident.title)}
      roleLabel={display?.roleLabel}
      isActive={sameChat(chat, activeThreadRef)}
      pinned={entry.pinned}
      badge={incidentLivePhase(incident)}
      alarm={incidentAlarmTarget(incident)}
      hasChat={!!chat}
      ringKeys={ringKeys}
      facts={
        <>
          <IncidentCustomers incident={incident} />
          <IncidentFacts hideCustomerCount incident={incident} />
          {leadFix ? (
            <Text
              numberOfLines={1}
              className={cn(
                "self-start overflow-hidden rounded-full px-2 py-0.5 text-xs font-t3-bold tabular-nums",
                leadFix.blocked
                  ? "bg-danger-foreground/15 text-danger-foreground"
                  : "bg-secondary text-foreground",
              )}
            >
              {`Hotfix · ${leadFix.stageLabel}${leadFix.prNumber !== null ? ` #${leadFix.prNumber}` : ""}`}
            </Text>
          ) : null}
        </>
      }
      details={<AllIncidentCustomers incident={incident} />}
      childChats={childChats}
      onOpen={openChat}
      onOpenChild={openChildChat}
      onOpenRoom={openRoom}
      onOpenFactory={openFactory}
      close={close}
    />
  );
}

/** The only part of a group that ticks, so a countdown never re-renders the cards under it. */
function AlarmCountdown({ alarm, className }: { alarm: AlarmTarget; className: string }) {
  const now = useVisibleSecondClock(alarm.alarmState === "armed");
  return (
    <Text
      numberOfLines={1}
      accessibilityLabel={alarmLabel(alarm, now) ?? undefined}
      className={className}
    >
      {compactAlarmLabel(alarm, now)}
    </Text>
  );
}

/** How many alerts an open group mounts before a person asks for more. */
const ALERT_PAGE = 8;

function MoreAlerts({ hidden, onPress }: { hidden: number; onPress: () => void }) {
  return hidden > 0 ? (
    <Button label={`Show ${hidden} more`} size="compact" fullWidth onPress={onPress} />
  ) : null;
}

function AlertGroup({
  total,
  summary,
  standalone,
  ringing,
  activeThreadRef,
  hasActiveChat,
  atLeast,
  children,
}: {
  /** Alerts with a card. The ringing chats in `standalone` come on top. */
  total: number;
  /** What the alerts say together. A ringing chat speaks over it. */
  summary: HudGroupSummary;
  /** Ringing chats that belong to no alert. */
  standalone: readonly string[];
  ringing: boolean;
  activeThreadRef: ScopedThreadRef | null;
  /** The open chat belongs to an emergency in this group. */
  hasActiveChat: boolean;
  /** How many cards show whatever the page, so a ringing or open one is never folded away. */
  atLeast: number;
  /** The first `limit` cards. */
  children: (close: () => void, limit: number) => ReactNode;
}) {
  const gt = useGT();
  const openChatKey = activeThreadRef ? scopedThreadKey(activeThreadRef) : null;
  const [choice, setChoice] = useState<{ open: boolean; openChatKey: string | null }>();
  // Folding the group by hand lasts until any other chat opens, so coming back to an emergency
  // through an ordinary chat shows it again.
  if (choice && choice.openChatKey !== openChatKey) setChoice(undefined);
  const [page, setPage] = useState(ALERT_PAGE);
  const limit = Math.max(page, atLeast);
  const count = total + standalone.length;
  const isOpen =
    choice && choice.openChatKey === openChatKey ? choice.open : count === 1 || hasActiveChat;
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const reveal = (y: number) => list.current?.scrollTo({ y: Math.max(0, y - 12), animated: false });
  // Back to the default, so a lone emergency is still in view on the way back from its chat.
  const close = () => setChoice(undefined);
  const calm = !ringing && summary.calm;
  const alarm = ringing ? undefined : summary.alarm;
  const label = ringing ? gt`Ringing` : summary.label;
  const tone = calm ? "text-adaptive-amber-700-300" : "text-danger-foreground";
  const status = cn("text-xs font-t3-medium tabular-nums", tone);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: isOpen }}
        className={cn(
          "min-h-[44px] flex-row items-center gap-2 rounded-xl px-3 active:opacity-60",
          calm ? "bg-adaptive-amber-700-300/10" : "bg-danger-foreground/10",
        )}
        onPress={() => setChoice({ open: !isOpen, openChatKey })}
      >
        <View
          className={cn(
            "size-2 rounded-full",
            calm ? "bg-adaptive-amber-700-300" : "bg-danger-foreground",
          )}
        />
        <Text numberOfLines={1} className={cn("min-w-0 flex-1 text-sm font-t3-bold", tone)}>
          {count === 1 ? gt`1 Emergency` : gt`${{ count }} Emergencies`}
        </Text>
        {alarm ? (
          <AlarmCountdown alarm={alarm} className={status} />
        ) : label ? (
          <Text numberOfLines={1} className={status}>
            {label}
          </Text>
        ) : null}
        <SymbolView
          name={isOpen ? "chevron.down" : "chevron.right"}
          size={14}
          tintColorClassName={calm ? "accent-adaptive-amber-700-300" : "accent-danger-foreground"}
        />
      </Pressable>
      {isOpen ? (
        <ScrollView
          ref={list}
          className="max-h-96"
          contentContainerClassName="gap-2 pt-1.5"
          nestedScrollEnabled
        >
          {standalone.map((key) => (
            <RingingThread key={key} ringKey={key} close={close} />
          ))}
          <RevealRowContext value={reveal}>{children(close, limit)}</RevealRowContext>
          <MoreAlerts hidden={total - limit} onPress={() => setPage(limit + ALERT_PAGE)} />
        </ScrollView>
      ) : null}
    </View>
  );
}

function Emergencies({
  entries,
  activeThreadRef,
  rings,
}: {
  entries: readonly FleetHudEmergency[];
  activeThreadRef: ScopedThreadRef | null;
  rings: ReadonlyMap<string, string>;
}) {
  const servers = useAtomValue(focusEnvironment.servers);
  const { alerts, standalone } = groupRings(entries, rings, (entry) =>
    taskThreadKeys(entry, servers),
  );
  const isActive = ({ entry }: (typeof alerts)[number]) =>
    taskEmergencyHasActiveThread(entry, activeThreadRef, servers);
  return (
    <AlertGroup
      total={alerts.length}
      summary={summarizeHudEmergencyGroup(entries)}
      standalone={standalone}
      ringing={rings.size > 0}
      activeThreadRef={activeThreadRef}
      hasActiveChat={alerts.some(isActive)}
      atLeast={alerts.findLastIndex((alert) => alert.ringKeys.length > 0 || isActive(alert)) + 1}
    >
      {(close, limit) =>
        alerts
          .slice(0, limit)
          .map(({ entry, ringKeys }) => (
            <Emergency
              key={entry.task.id}
              entry={entry}
              activeThreadRef={activeThreadRef}
              ringKeys={ringKeys}
              close={close}
            />
          ))
      }
    </AlertGroup>
  );
}

function Incidents({
  entries,
  activeThreadRef,
  rings,
}: {
  entries: readonly FleetHudIncident[];
  activeThreadRef: ScopedThreadRef | null;
  rings: ReadonlyMap<string, string>;
}) {
  const servers = useAtomValue(focusEnvironment.servers);
  const { alerts, standalone } = groupRings(entries, rings, ({ environmentId, incident }) =>
    incidentThreadKeys(incident, environmentId, servers),
  );
  const isActive = ({ entry }: (typeof alerts)[number]) =>
    incidentHasActiveThread(entry, activeThreadRef, servers);
  return (
    <AlertGroup
      total={alerts.length}
      summary={summarizeHudIncidentGroup(entries)}
      standalone={standalone}
      ringing={rings.size > 0}
      activeThreadRef={activeThreadRef}
      hasActiveChat={alerts.some(isActive)}
      atLeast={alerts.findLastIndex((alert) => alert.ringKeys.length > 0 || isActive(alert)) + 1}
    >
      {(close, limit) =>
        alerts
          .slice(0, limit)
          .map(({ entry, ringKeys }) => (
            <Incident
              key={entry.incident.id}
              entry={entry}
              activeThreadRef={activeThreadRef}
              ringKeys={ringKeys}
              close={close}
            />
          ))
      }
    </AlertGroup>
  );
}

const messKindName: Record<FleetMessAlert["kind"], string> = {
  mess_report: "Mess Report",
  release_paused: "Release Paused",
};

/** Opens the chat of the turn that raised the alert, or its task before any turn has a chat. */
function MessAlert({
  alert,
  row = false,
  onOpen,
}: {
  alert: FleetMessAlert;
  /** Sits in an expanded group, which already carries the tint. */
  row?: boolean;
  onOpen?: () => void;
}) {
  const navigation = useNavigation();
  const openChat = useOpenLinkedThread();
  const { environmentId, task, kind, summary, blastRadius } = alert;
  const amber = kind === "release_paused";
  const tint = amber ? "accent-adaptive-amber-700-300" : "accent-danger-foreground";
  const title = `${landmark(task)} · ${messKindName[kind]}`;
  const broke = summary?.trim();
  const reach = blastRadius?.trim();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[title, broke, reach && `Blast radius: ${reach}`]
        .filter(Boolean)
        .join(". ")}
      accessibilityHint="Opens the task’s chat"
      className={cn(
        "min-h-[44px] flex-row items-center gap-2 px-3 py-1.5 active:opacity-60",
        row
          ? "border-b border-border"
          : amber
            ? "rounded-xl bg-adaptive-amber-700-300/10"
            : "rounded-xl bg-danger-foreground/10",
      )}
      onPress={() => {
        onOpen?.();
        const thread = latestWorkChat(task, environmentId);
        if (thread) openChat(thread);
        else navigation.navigate("TaskGraph", { environmentId, nodeId: task.id, explicit: true });
      }}
    >
      <SymbolView name="exclamationmark.triangle" size={17} tintColorClassName={tint} />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text
          numberOfLines={2}
          className={cn(
            "text-sm font-t3-bold",
            amber ? "text-adaptive-amber-700-300" : "text-danger-foreground",
          )}
        >
          {title}
        </Text>
        {broke ? (
          <Text numberOfLines={2} className="text-xs">
            {broke}
          </Text>
        ) : null}
        {reach ? (
          <Text numberOfLines={2} className="text-xs text-foreground-muted">
            {`Blast radius: ${reach}`}
          </Text>
        ) : null}
      </View>
      <SymbolView name="chevron.right" size={14} tintColorClassName={tint} />
    </Pressable>
  );
}

/** Broken work and stalled rollouts: one alert opens directly, several fold into a group. */
function MessStrip({ alerts }: { alerts: readonly FleetMessAlert[] }) {
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(ALERT_PAGE);
  const [first] = alerts;
  if (!first) return null;
  if (alerts.length === 1) return <MessAlert alert={first} />;
  const amber = alerts.every(({ kind }) => kind === "release_paused");
  const label = alerts.every(({ kind }) => kind === "mess_report")
    ? "Mess Reports"
    : "Factory Alerts";
  const tint = amber ? "accent-adaptive-amber-700-300" : "accent-danger-foreground";
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        className={cn(
          "min-h-[44px] flex-row items-center gap-2 rounded-xl px-3 active:opacity-60",
          amber ? "bg-adaptive-amber-700-300/10" : "bg-danger-foreground/10",
        )}
        onPress={() => setExpanded(!expanded)}
      >
        <SymbolView name="exclamationmark.triangle" size={17} tintColorClassName={tint} />
        <Text
          numberOfLines={1}
          className={cn(
            "min-w-0 flex-1 text-sm font-t3-bold",
            amber ? "text-adaptive-amber-700-300" : "text-danger-foreground",
          )}
        >
          {`${alerts.length} ${label}`}
        </Text>
        <SymbolView
          name={expanded ? "chevron.down" : "chevron.right"}
          size={14}
          tintColorClassName={tint}
        />
      </Pressable>
      {expanded ? (
        <ScrollView className="max-h-64" nestedScrollEnabled>
          {alerts.slice(0, limit).map((alert) => (
            <MessAlert key={alert.task.id} row alert={alert} onOpen={() => setExpanded(false)} />
          ))}
          <MoreAlerts hidden={alerts.length - limit} onPress={() => setLimit(limit + ALERT_PAGE)} />
        </ScrollView>
      ) : null}
    </View>
  );
}

function Override({
  environmentId,
  override,
}: {
  environmentId: EnvironmentId;
  override: FactoryFounderOverride;
}) {
  const gt = useGT();
  const { busy, readOnly, submit } = useFactoryAction(environmentId);
  const overrideId = override.id;
  const answer = (decision: "approve" | "reject") => {
    if (!overrideId) return;
    Dialog.confirm({
      title: decision === "approve" ? gt`Approve this override?` : gt`Reject this override?`,
      message: override.reason,
      confirmText: decision === "approve" ? gt`Approve` : gt`Reject`,
      onConfirm: () =>
        void submit({ environmentId, action: "resolve_override", overrideId, decision }),
    });
  };
  return (
    <View className="gap-3 border-b border-border pb-4">
      <Text selectable className="text-base font-t3-medium">
        {override.reason || gt`Founder override`}
      </Text>
      {overrideMutations(override).map(({ verb, fields }) => (
        <View
          key={`${verb}:${fields.map(([k, v]) => `${k}=${v}`).join("|")}`}
          className="gap-1 rounded-xl bg-secondary p-3"
        >
          <Text selectable className="text-sm font-t3-bold">
            {verb}
          </Text>
          {fields.map(([key, value]) => (
            <Text key={key} selectable className="text-sm leading-5">
              <Text className="text-foreground-muted">{key} · </Text>
              {value}
            </Text>
          ))}
        </View>
      ))}
      {!readOnly && overrideId ? (
        <View className="flex-row flex-wrap gap-2">
          <Button label={gt`Reject`} disabled={busy} onPress={() => answer("reject")} />
          <Button
            label={gt`Approve`}
            tone="primary"
            disabled={busy || !override.actions.length}
            onPress={() => answer("approve")}
          />
        </View>
      ) : (
        <Text className="text-sm text-foreground-muted">{gt`Read only`}</Text>
      )}
    </View>
  );
}

const emptyRings: ReadonlyMap<string, string> = new Map();

export function FactoryHud({
  activeThreadKey,
}: {
  /** The open chat. Its emergency stays listed and marked, even once dismissed. */
  activeThreadKey?: string | null | undefined;
}) {
  const gt = useGT();
  const servers = useAtomValue(focusEnvironment.servers);
  const tasks = useAtomValue(factoryTasksAtom);
  const rings = useAtomValue(environmentThreadShells.ringsAtom);
  const activeThreadRef = activeThreadKey ? parseScopedThreadKey(activeThreadKey) : null;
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
  const overrides = fleetOverrides(servers);
  const messes = fleetMessReports(servers);
  const [showOverrides, setShowOverrides] = useState(false);
  if (showOverrides && !overrides.length) setShowOverrides(false);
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
  if (!hasIncidents && !hasEmergencies && !overrides.length && !messes.length) return null;
  const approval = gt`Founder override`;
  return (
    <View className="gap-1 px-3 pb-1">
      {hasIncidents && incidents ? (
        <Incidents entries={incidents} activeThreadRef={activeThreadRef} rings={rings} />
      ) : null}
      {hasEmergencies ? (
        <Emergencies
          entries={emergencies}
          activeThreadRef={activeThreadRef}
          rings={hasIncidents ? emptyRings : rings}
        />
      ) : null}
      <MessStrip alerts={messes} />
      {overrides.length ? (
        <Pressable
          accessibilityRole="button"
          className="min-h-[44px] flex-row items-center gap-2 rounded-xl bg-adaptive-amber-700-300/10 px-3 active:opacity-60"
          onPress={() => setShowOverrides(true)}
        >
          <SymbolView
            name="exclamationmark.shield"
            size={17}
            tintColorClassName="accent-adaptive-amber-700-300"
          />
          <Text className="flex-1 text-sm font-t3-medium text-adaptive-amber-700-300">
            {approval} · {overrides.length}
          </Text>
          <SymbolView
            name="chevron.right"
            size={14}
            tintColorClassName="accent-adaptive-amber-700-300"
          />
        </Pressable>
      ) : null}
      {showOverrides ? (
        <Sheet title={approval} onClose={() => setShowOverrides(false)}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="gap-4 px-5 pt-3 pb-10"
          >
            {overrides.map(({ key, environmentId, override }) => (
              <Override key={key} environmentId={environmentId} override={override} />
            ))}
          </ScrollView>
        </Sheet>
      ) : null}
    </View>
  );
}
