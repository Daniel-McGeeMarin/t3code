// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Incident Command copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import {
  alarmLabel,
  cleanEmergencyTitle,
  deliveryPhaseLabel,
  incidentHeaderChatButtons,
  taskStateName,
} from "@t3tools/client-runtime/state/factory-board";
import type { FocusServer } from "@t3tools/client-runtime/state/focus";
import {
  applyOptimisticIncidentOverlay,
  buildIncidentGraphTopology,
  fixPipelineSteps,
  fixStageLabel,
  formatDetectorName,
  formatDurationSeconds,
  formatIncidentClock,
  formatIncidentTimePt,
  formatModelBadge,
  formatRelativeAge,
  incidentDowntimeMetrics,
  incidentServerNow,
  incidentStageLabel,
  incidentStatusLabel,
  isFactoryIncidentServer,
  isIncidentControlSettled,
  productionOverviewState,
  readIncidentFeed,
  reconcileIncidentRoom,
  replicaParitySummary,
  resolveUnifiedIncidentSelection,
  selectUnifiedIncidents,
  sortAffectedCustomers,
  unifiedIncidentLookupId,
  type FixPipelineStep,
  type IncidentClock,
  type IncidentFeedEntry,
  type IncidentOptimisticOverlay,
  type LocatedUnifiedIncident,
  type PendingIncidentControl,
  type ReplicaParitySummary,
} from "@t3tools/client-runtime/state/incident-command";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  FactoryAlarmState,
  ProductionHealthSnapshot,
  UnifiedAffectedCustomer,
  UnifiedIncident,
  UnifiedIncidentChat,
  UnifiedIncidentFeed,
  UnifiedIncidentFix,
  UnifiedIncidentStatus,
} from "@t3tools/contracts/factory";
import * as Option from "effect/Option";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { focusEnvironment } from "../../state/focus";
import { PullRequestLink } from "./FactoryTurns";
import { incidentRowChat } from "./IncidentParts";
import { useFactoryAction } from "./useFactoryAction";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { useVisibleSecondClock } from "./use-visible-second-clock";
import {
  amberPill,
  EmergencyRoom,
  emeraldPill,
  pill,
  quietPill,
  RoomList,
  RoomNote,
  type RoomRow,
} from "./WarRoom";

interface IncidentRoom {
  readonly feeds: readonly IncidentFeedEntry[];
  /** A connected Factory has not answered yet. */
  readonly loading: boolean;
  /** Connected Factory servers that gave no feed, so nothing here speaks for them. */
  readonly uncovered: readonly EnvironmentId[];
}

const EMPTY_ROOM: IncidentRoom = { feeds: [], loading: false, uncovered: [] };

/** Publishes the same object until an answer changes, so a quiet poll re-renders nothing. */
const incidentRoomAtom = (
  label: string,
  query: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<UnifiedIncidentFeed, unknown>>,
  allowBoardSeed: boolean,
) =>
  Atom.make((get): IncidentRoom => {
    const feeds: IncidentFeedEntry[] = [];
    const uncovered: EnvironmentId[] = [];
    let loading = false;
    for (const server of get(focusEnvironment.servers)) {
      if (!isFactoryIncidentServer(server)) continue;
      const read = readIncidentFeed(server, get(query(server.environmentId)), { allowBoardSeed });
      if (read === "loading") loading = true;
      else if (typeof read === "string") uncovered.push(server.environmentId);
      else feeds.push(read);
    }
    return reconcileIncidentRoom(Option.getOrNull(get.self<IncidentRoom>()), {
      feeds,
      loading,
      uncovered,
    });
  }).pipe(Atom.withLabel(label));

const recentRoomAtom = incidentRoomAtom(
  "mobile-incident-feeds",
  (environmentId) => focusEnvironment.incidents({ environmentId }),
  true,
);
const lookupRoomAtom = Atom.family((incidentId: string) =>
  incidentRoomAtom(
    "mobile-incident-lookup",
    (environmentId) => focusEnvironment.incident({ environmentId, incidentId }),
    false,
  ),
);
const noLookupAtom = Atom.make(EMPTY_ROOM);

/** Red is an outage, amber is reduced or held, green is healthy or in progress. */
type Tone = "critical" | "attention" | "live" | "neutral";

const tonePill: Record<Tone, string> = {
  critical: "bg-danger-foreground/15 text-danger-foreground",
  attention: amberPill,
  live: emeraldPill,
  neutral: quietPill,
};
const toneDot: Record<Tone, string> = {
  critical: "bg-danger-foreground",
  attention: "bg-adaptive-amber-700-300",
  live: "bg-adaptive-emerald-700-300",
  neutral: "bg-foreground-muted/40",
};
const toneText: Record<Tone, string> = {
  critical: "text-danger-foreground",
  attention: "text-adaptive-amber-700-300",
  live: "text-adaptive-emerald-700-300",
  neutral: "text-foreground",
};
const toneBorder: Record<Tone, string> = {
  critical: "border-danger-foreground/55",
  attention: "border-adaptive-amber-700-300/45",
  live: "border-border",
  neutral: "border-border",
};
/** The one filled pill, for an outage nobody has contained. */
const loudPill = "bg-danger-foreground text-screen";

const incidentTone: Record<UnifiedIncidentStatus, Tone> = {
  stalled: "critical",
  degraded: "attention",
  contained: "attention",
  recovered: "live",
};
const productionTone: Record<ProductionHealthSnapshot["status"], Tone> = {
  stalled: "critical",
  degraded: "attention",
  healthy: "live",
  unknown: "neutral",
};
const parityTone: Record<ReplicaParitySummary["state"], Tone> = {
  converged: "live",
  drifted: "critical",
  single: "neutral",
  unknown: "neutral",
};
const alarmPill: Record<FactoryAlarmState, string> = {
  none: quietPill,
  armed: amberPill,
  firing: loudPill,
  cancelled: quietPill,
  acked: quietPill,
};

const plural = (value: number, one: string, many = `${one}s`) =>
  `${value.toLocaleString("en-US")} ${value === 1 ? one : many}`;

/** When this device received the answer a production snapshot came with. */
function clockOf(
  feeds: readonly IncidentFeedEntry[],
  answer: { readonly production: ProductionHealthSnapshot; readonly serverTime: string },
): IncidentClock {
  const source = feeds.find(({ feed }) => feed.production === answer.production);
  return {
    serverTime: answer.serverTime,
    fetchedAtMs: source?.fetchedAtMs ?? Date.parse(answer.serverTime),
  };
}

function SectionTitle({ title, count, note }: { title: string; count?: number; note?: string }) {
  return (
    <View className="gap-0.5">
      <View className="flex-row items-center gap-1.5">
        <Text accessibilityRole="header" className="text-[13px] font-t3-bold text-foreground">
          {title}
        </Text>
        {count === undefined ? null : (
          <Text className="text-[13px] tabular-nums text-foreground-muted">{count}</Text>
        )}
      </View>
      {note ? <Text className="text-xs text-foreground-muted">{note}</Text> : null}
    </View>
  );
}

/** One row of a card the list draws row by row, so a long card never mounts whole. */
function CardSlice({
  index,
  count,
  children,
}: {
  index: number;
  count: number;
  children: ReactNode;
}) {
  return (
    <View
      className={cn(
        "overflow-hidden border-x border-t border-border bg-card",
        index === 0 && "rounded-t-2xl",
        index === count - 1 && "rounded-b-2xl border-b",
      )}
    >
      {children}
    </View>
  );
}

function IncidentStatusPill({ status }: { status: UnifiedIncidentStatus }) {
  return (
    <Text
      className={cn(
        pill,
        "font-t3-bold",
        status === "stalled" ? loudPill : tonePill[incidentTone[status]],
      )}
    >
      {incidentStatusLabel(status)}
    </Text>
  );
}

/** Ticks while the incident is open. A recovered one shows its final duration without a timer. */
function Downtime({
  incident,
  clock,
  className,
}: {
  incident: UnifiedIncident;
  clock: IncidentClock;
  className: string;
}) {
  const now = useVisibleSecondClock(incident.status !== "recovered");
  const { totalSeconds } = incidentDowntimeMetrics(incident, now, {
    serverTimeIso: clock.serverTime,
    fetchedAtMs: clock.fetchedAtMs,
  });
  return <Text className={cn("tabular-nums", className)}>{formatIncidentClock(totalSeconds)}</Text>;
}

function IncidentListRow({
  item,
  clock,
  selected,
  onPress,
}: {
  item: LocatedUnifiedIncident;
  clock: IncidentClock;
  selected: boolean;
  onPress: () => void;
}) {
  const { incident, stale } = item;
  const customers = incident.affectedCustomers.length;
  const nowMs = Date.parse(item.serverTime);
  const facts = [
    customers ? plural(customers, "customer") : incident.platform ? "Platform" : null,
    plural(incident.alertCount, "alert"),
    `Started ${formatIncidentTimePt(incident.startedAt, nowMs)}`,
    incident.recoveredAt ? `Recovered ${formatIncidentTimePt(incident.recoveredAt, nowMs)}` : null,
    stale ? "Last known" : null,
  ].filter(Boolean);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      className={cn("min-h-[44px] gap-1.5 p-3 active:bg-secondary", selected && "bg-secondary")}
      onPress={onPress}
    >
      <View className="flex-row items-center gap-2">
        <IncidentStatusPill status={incident.status} />
        <Downtime
          incident={incident}
          clock={clock}
          className="ml-auto text-[13px] font-t3-bold text-foreground"
        />
        <SymbolView name="chevron.right" size={12} tintColorClassName="accent-foreground-muted" />
      </View>
      <Text numberOfLines={2} className="text-sm font-t3-medium text-foreground">
        {cleanEmergencyTitle(incident.title)}
      </Text>
      <Text className="text-xs tabular-nums text-foreground-muted">{facts.join(" · ")}</Text>
    </Pressable>
  );
}

function incidentListRows(
  items: readonly LocatedUnifiedIncident[],
  feeds: readonly IncidentFeedEntry[],
  selectedId: string | undefined,
  onPick: (id: string) => void,
): RoomRow[] {
  return items.map((item, index) => ({
    key: `list:${item.incident.id}`,
    type: "list",
    gap: index ? "none" : "row",
    node: (
      <CardSlice index={index} count={items.length}>
        <IncidentListRow
          item={item}
          clock={clockOf(feeds, item)}
          selected={item.incident.id === selectedId}
          onPress={() => onPick(item.incident.id)}
        />
      </CardSlice>
    ),
  }));
}

/** Every incident one tap from the one on screen. The full list opens in place under it. */
function IncidentSwitcher({
  items,
  selectedId,
  listed,
  onList,
  onPick,
}: {
  items: readonly LocatedUnifiedIncident[];
  selectedId: string;
  listed: boolean;
  onList: () => void;
  onPick: (id: string | undefined) => void;
}) {
  return (
    <View className="gap-2">
      <View className="flex-row items-center">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: listed }}
          className="min-h-[44px] flex-1 flex-row items-center gap-1.5 active:opacity-60"
          onPress={onList}
        >
          <Text className="text-[13px] font-t3-bold text-foreground">All incidents</Text>
          <Text className="text-[13px] tabular-nums text-foreground-muted">{items.length}</Text>
          <SymbolView
            name={listed ? "chevron.up" : "chevron.down"}
            size={12}
            tintColorClassName="accent-foreground-muted"
          />
        </Pressable>
        {items.every(({ incident }) => incident.status === "recovered") ? (
          <Button label="Overview" size="compact" tone="text" onPress={() => onPick(undefined)} />
        ) : null}
      </View>
      {listed ? null : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="-mx-4"
          contentContainerClassName="gap-2 px-4"
        >
          {items.map(({ incident }) => {
            const selected = incident.id === selectedId;
            const label = cleanEmergencyTitle(incident.title);
            return (
              <Pressable
                key={incident.id}
                accessibilityRole="button"
                accessibilityLabel={`${label}, ${incidentStatusLabel(incident.status)}`}
                accessibilityState={{ selected }}
                className={cn(
                  "min-h-[44px] max-w-[260px] flex-row items-center gap-2 rounded-full border px-3.5 active:opacity-60",
                  selected ? "border-foreground bg-secondary" : "border-border bg-card",
                )}
                onPress={() => onPick(incident.id)}
              >
                <View
                  className={cn("size-2 rounded-full", toneDot[incidentTone[incident.status]])}
                />
                <Text
                  numberOfLines={1}
                  className={cn(
                    "shrink text-[13px] font-t3-medium",
                    selected ? "text-foreground" : "text-foreground-muted",
                  )}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

function AlarmPill({ incident, clock }: { incident: UnifiedIncident; clock: IncidentClock }) {
  const { alarmState, ringAt } = incident;
  const now = incidentServerNow(clock, useVisibleSecondClock(alarmState === "armed"));
  const label =
    alarmState === "cancelled"
      ? "Alarm silenced"
      : alarmLabel({ alarmState, alarmFireAt: ringAt }, now);
  return label ? (
    <Text className={cn(pill, "tabular-nums", alarmPill[alarmState])}>{label}</Text>
  ) : null;
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <View accessible accessibilityLabel={`${label}: ${value}`} className="min-w-0 flex-1 gap-0.5">
      <Text className="text-[11px] text-foreground-muted">{label}</Text>
      <Text className="text-[15px] font-t3-bold tabular-nums text-foreground">{value}</Text>
    </View>
  );
}

function DowntimeReadouts({
  incident,
  clock,
}: {
  incident: UnifiedIncident;
  clock: IncidentClock;
}) {
  const { timeToContainSeconds, timeToRecoverSeconds, ongoing } = incidentDowntimeMetrics(
    incident,
    clock.fetchedAtMs,
  );
  return (
    <View className="gap-3">
      <View accessible>
        <Text className="text-[11px] text-foreground-muted">Total downtime</Text>
        <Downtime
          incident={incident}
          clock={clock}
          className={cn(
            "text-[34px] leading-[40px] font-t3-bold",
            toneText[incidentTone[incident.status]],
          )}
        />
      </View>
      <View className="flex-row gap-3">
        <Metric
          label="Time to contain"
          value={
            timeToContainSeconds === null
              ? incident.status === "stalled" || incident.status === "degraded"
                ? "Not contained"
                : "--"
              : formatIncidentClock(timeToContainSeconds)
          }
        />
        <Metric
          label="Time to recover"
          value={
            timeToRecoverSeconds === null
              ? ongoing
                ? "Not recovered"
                : "--"
              : formatIncidentClock(timeToRecoverSeconds)
          }
        />
      </View>
    </View>
  );
}

const SNOOZE_MINUTES = 15;

/**
 * The incident as a person's own presses left it, and the presses themselves. Everything on the
 * page reads this one copy, so the header and the remediation rail change together. A press holds
 * until the server reports a change, and a rejected one returns to what the server last said.
 */
function useIncidentControls(located: LocatedUnifiedIncident, clock: IncidentClock) {
  const { environmentId, stale, incident } = located;
  const { busy, readOnly, submit } = useFactoryAction(environmentId);
  const [alarm, setAlarm] = useState<PendingIncidentControl | null>(null);
  const [hud, setHud] = useState<PendingIncidentControl | null>(null);
  const reportedAlarm = `${incident.alarmState} ${incident.ringAt} ${incident.status}`;
  const reportedHud = String(incident.emergencyDismissedAt);
  if (alarm && isIncidentControlSettled(alarm, reportedAlarm, clock.fetchedAtMs)) setAlarm(null);
  if (hud && isIncidentControlSettled(hud, reportedHud, clock.fetchedAtMs)) setHud(null);
  const press = async (
    set: typeof setAlarm,
    before: string,
    change: Omit<IncidentOptimisticOverlay, "appliedAtMs">,
    input: Parameters<typeof submit>[0],
  ) => {
    if (stale) return;
    set({ overlay: { ...change, appliedAtMs: Date.now() }, before, acceptedAtMs: null });
    const accepted = await submit(input);
    const acceptedAtMs = Date.now();
    set((pending) => (accepted && pending ? { ...pending, acceptedAtMs } : null));
  };
  const serverIso = (afterMs = 0) =>
    new Date(incidentServerNow(clock, Date.now()) + afterMs).toISOString();
  const target = {
    environmentId,
    taskId: incident.id,
    expectedGeneration: incident.generation,
  };
  return {
    incident: applyOptimisticIncidentOverlay(
      applyOptimisticIncidentOverlay(incident, alarm?.overlay),
      hud?.overlay,
    ),
    busy,
    readOnly,
    containAndSilence: () =>
      press(
        setAlarm,
        reportedAlarm,
        {
          alarmState: "cancelled",
          ringAt: null,
          status: "contained",
          containedAt: incident.containedAt ?? serverIso(),
        },
        {
          ...target,
          action: "alarm_action",
          alarmAction: "cancel",
          reason: "Contained and silenced from Incident Command",
        },
      ),
    snooze: () =>
      press(
        setAlarm,
        reportedAlarm,
        { alarmState: "armed", ringAt: serverIso(SNOOZE_MINUTES * 60_000) },
        {
          ...target,
          action: "alarm_action",
          alarmAction: "snooze",
          minutes: SNOOZE_MINUTES,
          reason: "Snoozed 15m from Incident Command",
        },
      ),
    setDismissed: (dismissed: boolean) =>
      press(
        setHud,
        reportedHud,
        { emergencyDismissedAt: dismissed ? serverIso() : null },
        { ...target, action: "dismiss_emergency", dismissed },
      ),
  };
}

function IncidentStatusCard({
  environmentId,
  stale,
  clock,
  controls,
  onControl,
}: {
  environmentId: EnvironmentId;
  stale: boolean;
  clock: IncidentClock;
  controls: ReturnType<typeof useIncidentControls>;
  /** Keeps this incident on screen when the control changes its rank among the others. */
  onControl: () => void;
}) {
  const { incident, busy, readOnly, containAndSilence, snooze, setDismissed } = controls;
  const navigation = useNavigation();
  const openChat = useOpenLinkedThread();
  const [confirmContain, setConfirmContain] = useState(false);
  const servers = useAtomValue(focusEnvironment.servers);
  const { primary, secondary } = incidentHeaderChatButtons(incident, environmentId, servers);
  const pinned = incident.emergencyDismissedAt === null;
  const alarmOpen =
    incident.status !== "recovered" &&
    (incident.alarmState === "firing" || incident.alarmState === "armed");
  const disabled = busy || readOnly || stale;
  const control = (press: () => Promise<void>) => {
    onControl();
    void press();
  };
  return (
    <View
      className={cn(
        "gap-3.5 rounded-2xl border bg-card p-3.5",
        toneBorder[incidentTone[incident.status]],
        stale && "opacity-75",
      )}
    >
      <View className="gap-2">
        <View className="flex-row flex-wrap items-center gap-1.5">
          <IncidentStatusPill status={incident.status} />
          {incident.stage === incident.status ? null : (
            <Text className={cn(pill, quietPill)}>{incidentStageLabel(incident.stage)}</Text>
          )}
          <AlarmPill incident={incident} clock={clock} />
          {incident.platform ? <Text className={cn(pill, quietPill)}>Platform</Text> : null}
          {incident.regions.map((region) => (
            <Text key={region} className={cn(pill, quietPill)}>
              {region}
            </Text>
          ))}
          {stale ? <Text className="text-[11px] text-foreground-muted">Last known</Text> : null}
        </View>
        <Text className="text-[17px] leading-[22px] font-t3-bold text-foreground">
          {cleanEmergencyTitle(incident.title)}
        </Text>
        <Text className="text-xs tabular-nums text-foreground-muted">
          {`Started ${formatIncidentTimePt(incident.startedAt, Date.parse(clock.serverTime))} · ${plural(incident.alertCount, "alert")} unified`}
        </Text>
      </View>
      <DowntimeReadouts incident={incident} clock={clock} />
      <View className="gap-2">
        {primary ? (
          <Button
            label={primary.label}
            icon="bubble.left"
            tone="primary"
            fullWidth
            onPress={() => openChat(primary.ref)}
          />
        ) : (
          <Button
            label="Open in Factory"
            accessibilityHint="No chat is linked to this incident yet"
            icon="point.3.connected.trianglepath.dotted"
            tone="primary"
            fullWidth
            onPress={() =>
              navigation.navigate("TaskGraph", {
                environmentId,
                nodeId: incident.id,
                explicit: true,
              })
            }
          />
        )}
        {secondary ? (
          <Button
            label={secondary.label}
            icon="bubble.left.and.bubble.right"
            fullWidth
            onPress={() => openChat(secondary.ref)}
          />
        ) : null}
        {alarmOpen ? (
          confirmContain ? (
            <View className="gap-2">
              <Text className="text-xs text-foreground-muted">
                Cancelling the alarm marks this outage contained.
              </Text>
              <View className="flex-row gap-2">
                <View className="min-w-0 flex-1">
                  <Button
                    label="Confirm contain & silence"
                    icon="slash.circle"
                    size="compact"
                    tone="primary"
                    fullWidth
                    disabled={disabled}
                    onPress={() => {
                      setConfirmContain(false);
                      control(containAndSilence);
                    }}
                  />
                </View>
                <View className="min-w-0 flex-1">
                  <Button
                    label="Cancel"
                    size="compact"
                    tone="text"
                    fullWidth
                    disabled={busy}
                    onPress={() => setConfirmContain(false)}
                  />
                </View>
              </View>
            </View>
          ) : (
            <View className="flex-row gap-2">
              <View className="min-w-0 flex-1">
                <Button
                  label={`Snooze ${SNOOZE_MINUTES}m`}
                  accessibilityLabel={`Snooze alarm for ${SNOOZE_MINUTES} minutes`}
                  icon="clock"
                  size="compact"
                  fullWidth
                  disabled={disabled}
                  onPress={() => control(snooze)}
                />
              </View>
              <View className="min-w-0 flex-1">
                <Button
                  label="Contain & silence"
                  icon="slash.circle"
                  size="compact"
                  fullWidth
                  disabled={disabled}
                  onPress={() => setConfirmContain(true)}
                />
              </View>
            </View>
          )
        ) : null}
        <Button
          label={pinned ? "Dismiss from HUD" : "Pin to HUD"}
          icon={pinned ? "pin.slash" : "pin"}
          size="compact"
          tone={pinned ? "text" : "secondary"}
          fullWidth
          disabled={disabled}
          onPress={() => control(() => setDismissed(pinned))}
        />
        {stale ? (
          <Text className="text-xs text-foreground-muted">Controls paused while reconnecting.</Text>
        ) : readOnly ? (
          <Text className="text-center text-xs text-foreground-muted">
            Reconnect with operator access to use these controls.
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function Vital({
  label,
  value,
  detail,
  tone = "neutral",
  wide = false,
  expanded,
  onToggle,
}: {
  label: string;
  value: string;
  detail?: string | undefined;
  tone?: Tone;
  wide?: boolean;
  /** Set with `onToggle` on a tile whose rows open below the grid. */
  expanded?: boolean;
  onToggle?: (() => void) | undefined;
}) {
  return (
    <Pressable
      accessible
      accessibilityRole={onToggle ? "button" : "text"}
      accessibilityLabel={[label, value, detail].filter(Boolean).join(", ")}
      accessibilityState={onToggle ? { expanded: expanded === true } : {}}
      disabled={!onToggle}
      className={cn(
        "flex-1 gap-0.5 rounded-xl bg-secondary px-3 py-2.5 active:opacity-60",
        wide ? "min-w-full" : "min-w-[45%]",
      )}
      onPress={onToggle}
    >
      <View className="flex-row items-center gap-1">
        <Text numberOfLines={1} className="min-w-0 flex-1 text-[11px] text-foreground-muted">
          {label}
        </Text>
        {onToggle ? (
          <SymbolView
            name={expanded ? "chevron.up" : "chevron.down"}
            size={11}
            tintColorClassName="accent-foreground-muted"
          />
        ) : null}
      </View>
      <Text
        numberOfLines={1}
        className={cn("text-[17px] font-t3-bold tabular-nums", toneText[tone])}
      >
        {value}
      </Text>
      {detail ? (
        <Text numberOfLines={2} className="text-[11px] tabular-nums text-foreground-muted">
          {detail}
        </Text>
      ) : null}
    </Pressable>
  );
}

function ReportAge({
  observedAt,
  clock,
  stale,
}: {
  observedAt: string | null;
  clock: IncidentClock;
  stale: boolean;
}) {
  const now = useVisibleSecondClock(observedAt !== null);
  const age = formatRelativeAge(observedAt, incidentServerNow(clock, now));
  return (
    <View className="ml-auto flex-row items-center gap-1">
      {stale ? (
        <SymbolView
          name="exclamationmark.triangle"
          size={11}
          tintColorClassName="accent-adaptive-amber-700-300"
        />
      ) : null}
      <Text
        className={cn(
          "text-[11px] tabular-nums",
          stale ? "text-adaptive-amber-700-300" : "text-foreground-muted",
        )}
      >
        {stale ? `Stale · ${age}` : age}
      </Text>
    </View>
  );
}

const count = (value: number | null) => (value === null ? "--" : value.toLocaleString("en-US"));

function SlowQueries({ production }: { production: ProductionHealthSnapshot }) {
  const queries = [...production.slowQueries].sort((a, b) => b.durationSeconds - a.durationSeconds);
  return queries.map((query) => (
    <View
      key={`${query.name}:${query.region ?? ""}`}
      className="gap-0.5 border-t border-border py-2"
    >
      <Text className="text-[13px] text-foreground">{query.name}</Text>
      <Text className="text-xs tabular-nums text-foreground-muted">
        {[
          query.region ?? "Region not reported",
          formatDurationSeconds(query.durationSeconds),
          query.count === undefined
            ? "Count not reported"
            : plural(query.count, "query", "queries"),
        ].join(" · ")}
      </Text>
    </View>
  ));
}

function Replicas({ production }: { production: ProductionHealthSnapshot }) {
  const { replicas } = production;
  const leader = replicas.find(({ role }) => role === "leader") ?? replicas[0];
  return replicas.map(({ name, role, version, ready }) => {
    const mismatched = version !== leader?.version;
    return (
      <View key={name} className="gap-0.5 border-t border-border py-2">
        <View className="flex-row items-center gap-2">
          <Text className="min-w-0 flex-1 text-[13px] text-foreground">{name}</Text>
          <View
            className={cn(
              "size-2 rounded-full",
              toneDot[ready === undefined ? "neutral" : ready ? "live" : "critical"],
            )}
          />
          <Text
            className={cn("text-xs", ready === false ? toneText.critical : "text-foreground-muted")}
          >
            {ready === undefined ? "Readiness unknown" : ready ? "Ready" : "Not ready"}
          </Text>
        </View>
        <Text className="text-xs text-foreground-muted">
          {`${role} · `}
          <Text className={cn("text-xs", mismatched && cn("font-t3-bold", toneText.critical))}>
            {version || "unknown"}
            {mismatched ? " · differs from the leader" : ""}
          </Text>
        </Text>
      </View>
    );
  });
}

/** One server's production snapshot. Queries and replicas open their rows in place below it. */
function ProductionVitals({
  production,
  clock,
  disconnected,
}: {
  production: ProductionHealthSnapshot;
  clock: IncidentClock;
  /** The snapshot is the last one its server sent before it dropped. */
  disconnected: boolean;
}) {
  const [detail, setDetail] = useState<"queries" | "replicas" | null>(null);
  const { runningVms, queuedJobs, slowQueries, stalledRegions, replicas } = production;
  const slowest = [...slowQueries].sort((a, b) => b.durationSeconds - a.durationSeconds)[0];
  const parity = replicaParitySummary(production);
  const starved = runningVms === 0 && (queuedJobs ?? 0) > 0;
  const open =
    (detail === "queries" && slowQueries.length) || (detail === "replicas" && replicas.length)
      ? detail
      : null;
  const toggle = (next: "queries" | "replicas") => () => setDetail(open === next ? null : next);
  return (
    <View className="gap-2.5 rounded-2xl border border-border bg-card p-3">
      <View className="flex-row items-center gap-2">
        <Text
          className={cn(
            pill,
            "font-t3-bold uppercase",
            production.status === "stalled"
              ? loudPill
              : tonePill[productionTone[production.status]],
          )}
        >{`Prod ${production.status}`}</Text>
        <ReportAge
          observedAt={production.observedAt}
          clock={clock}
          stale={production.stale || disconnected}
        />
      </View>
      {starved ? (
        <View
          accessible
          accessibilityRole="alert"
          className="flex-row items-center gap-2 rounded-xl bg-danger-foreground/10 px-3 py-2"
        >
          <SymbolView
            name="exclamationmark.triangle"
            size={14}
            tintColorClassName="accent-danger-foreground"
          />
          <Text className="min-w-0 flex-1 text-[13px] font-t3-bold text-danger-foreground">
            No VMs are running while jobs wait.
          </Text>
        </View>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        <Vital
          label="Running VMs"
          value={count(runningVms)}
          detail={starved ? "None while jobs wait" : undefined}
          tone={starved ? "critical" : "neutral"}
        />
        <Vital label="Queued jobs" value={count(queuedJobs)} detail="Waiting for a VM" />
        <Vital
          label="Oldest queue wait"
          value={formatDurationSeconds(production.oldestQueueWaitSeconds)}
        />
        <Vital
          label="Stalled regions"
          value={count(stalledRegions.length)}
          detail={stalledRegions.join(", ") || undefined}
          tone={stalledRegions.length ? "critical" : "neutral"}
        />
        <Vital
          wide
          label="Slow DB queries"
          value={count(slowQueries.length)}
          detail={slowest && `${slowest.name} · ${formatDurationSeconds(slowest.durationSeconds)}`}
          tone={slowQueries.length ? "attention" : "neutral"}
          expanded={open === "queries"}
          onToggle={slowQueries.length ? toggle("queries") : undefined}
        />
        {open === "queries" ? (
          <View className="min-w-full px-3">
            <SlowQueries production={production} />
          </View>
        ) : null}
        <Vital
          wide
          label="Replica parity"
          value={parity.label}
          detail={parity.detail}
          tone={parityTone[parity.state]}
          expanded={open === "replicas"}
          onToggle={replicas.length ? toggle("replicas") : undefined}
        />
        {open === "replicas" ? (
          <View className="min-w-full px-3">
            <Replicas production={production} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

const stepBar: Record<FixPipelineStep["state"], string> = {
  completed: "bg-adaptive-emerald-700-300",
  active: "bg-primary",
  blocked: "bg-danger-foreground",
  pending: "bg-foreground-muted/25",
};

function RemediationRail({ steps }: { steps: readonly FixPipelineStep[] }) {
  return (
    <View
      accessible
      accessibilityLabel={`Remediation: ${steps.map(({ label, state }) => `${label} ${state}`).join(", ")}`}
      className="flex-row gap-1"
    >
      {steps.map(({ key, label, state }) => (
        <View key={key} className="min-w-0 flex-1 gap-1">
          <View className={cn("h-1 rounded-full", stepBar[state])} />
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            className={cn(
              "text-[10px]",
              state === "active"
                ? "font-t3-bold text-foreground"
                : state === "blocked"
                  ? "font-t3-bold text-danger-foreground"
                  : "text-foreground-muted",
            )}
          >
            {label}
          </Text>
        </View>
      ))}
    </View>
  );
}

type Relation = "Folded into commander" | "Repaired by" | "Audited by";

/** One stop on the coordination line: how it relates to the stop above, its dot and its card. */
function TopologyNode({
  active,
  relation,
  first = false,
  last,
  children,
}: {
  active: boolean;
  relation?: Relation | undefined;
  first?: boolean;
  last: boolean;
  children: ReactNode;
}) {
  return (
    <View>
      {relation ? (
        <View className="flex-row gap-2.5">
          <View className="w-2.5 items-center">
            <View className="w-px flex-1 bg-border" />
          </View>
          <Text className="pb-1 text-[11px] text-foreground-muted">{relation}</Text>
        </View>
      ) : null}
      <View className="flex-row gap-2.5">
        <View className="w-2.5 items-center">
          <View className={cn("h-4 w-px", !first && "bg-border")} />
          <View className={cn("size-2.5 rounded-full", toneDot[active ? "live" : "neutral"])} />
          {last ? null : <View className="w-px flex-1 bg-border" />}
        </View>
        <View className={cn("min-w-0 flex-1", !last && "pb-2.5")}>{children}</View>
      </View>
    </View>
  );
}

const reviewBadge: Partial<
  Record<UnifiedIncidentFix["review"], readonly [label: string, look: string]>
> = {
  post_hoc: ["Post-hoc audit", quietPill],
  approved: ["Approved", emeraldPill],
  blocking: ["In review", amberPill],
};

function FixBadges({ fix }: { fix: UnifiedIncidentFix }) {
  const review = reviewBadge[fix.review];
  return (
    <>
      <Text className={cn(pill, fix.stage === "blocked" ? tonePill.critical : quietPill)}>
        {fixStageLabel(fix.stage)}
      </Text>
      {fix.sev1FastPath ? <Text className={cn(pill, amberPill)}>SEV1 fast path</Text> : null}
      {review ? <Text className={cn(pill, review[1])}>{review[0]}</Text> : null}
    </>
  );
}

/** Where a repair stands on its way to production. Only the active one draws the whole rail. */
function FixProgress({
  fix,
  incident,
  rail,
}: {
  fix: UnifiedIncidentFix;
  incident: UnifiedIncident;
  rail: boolean;
}) {
  const { delivery } = fix;
  const paused = delivery?.phase === "release_paused";
  const reason = paused ? delivery?.releasePauseReason?.trim() : undefined;
  return (
    <View className="gap-2.5 px-3 pb-3">
      {fix.repo ? (
        <Text numberOfLines={1} className="text-xs text-foreground-muted">
          {fix.repo}
        </Text>
      ) : null}
      {rail ? <RemediationRail steps={fixPipelineSteps(fix, incident)} /> : null}
      <PullRequestLink task={fix} />
      {delivery ? (
        <Text className={cn("text-xs", paused ? toneText.attention : "text-foreground-muted")}>
          {[deliveryPhaseLabel[delivery.phase], reason].filter(Boolean).join(". ")}
        </Text>
      ) : null}
      {fix.review === "post_hoc" && !fix.audit ? (
        <Text className="text-xs text-foreground-muted">Audit follows after the fix ships.</Text>
      ) : null}
    </View>
  );
}

/** One agent working the outage. It opens its chat, or its task while no chat is linked. */
function ChatCard({
  label,
  chat,
  incident,
  environmentId,
  nowMs,
  compact = false,
  badges,
  children,
}: {
  label: string;
  chat: UnifiedIncidentChat;
  incident: UnifiedIncident;
  environmentId: EnvironmentId;
  /** Decides whether a time needs its date. */
  nowMs: number;
  /** A folded chat: its title and one line of facts. */
  compact?: boolean;
  badges?: ReactNode;
  children?: ReactNode;
}) {
  const navigation = useNavigation();
  const openChat = useOpenLinkedThread();
  // A key rather than the ref, so a board poll that moves no link re-renders no card.
  const chatKey = useAtomValue(focusEnvironment.servers, (servers: readonly FocusServer[]) => {
    const ref = incidentRowChat(chat, incident, environmentId, servers);
    return ref ? threadKey(ref) : null;
  });
  const model = formatModelBadge(chat.model);
  const title = cleanEmergencyTitle(chat.title);
  const state = chat.active ? "Live" : taskStateName[chat.state];
  const started = chat.startedAt ? formatIncidentTimePt(chat.startedAt, nowMs) : null;
  return (
    <View className="overflow-hidden rounded-2xl border border-border bg-card">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[`${label}: ${title}`, state, started && `started ${started}`]
          .filter(Boolean)
          .join(", ")}
        accessibilityHint={chatKey ? "Opens the chat" : "Opens the task in Factory"}
        className={cn(
          "min-h-[44px] justify-center active:bg-secondary",
          compact ? "gap-0.5 px-3 py-2" : "gap-1.5 p-3",
        )}
        onPress={() =>
          chatKey
            ? openChat(parseThreadKey(chatKey))
            : navigation.navigate("TaskGraph", {
                environmentId: chat.environmentId ?? environmentId,
                nodeId: chat.taskId,
                explicit: true,
              })
        }
      >
        <View className="flex-row items-center gap-2">
          <Text
            numberOfLines={compact ? 2 : 1}
            className={cn(
              "min-w-0 flex-1",
              compact
                ? "text-[13px] text-foreground"
                : "text-[11px] font-t3-bold text-foreground-muted",
            )}
          >
            {compact ? title : label}
          </Text>
          <Text
            className={cn(
              "text-[11px] font-t3-medium",
              chat.active ? toneText.live : "text-foreground-muted",
            )}
          >
            {state}
          </Text>
          <SymbolView
            name={chatKey ? "chevron.right" : "point.3.connected.trianglepath.dotted"}
            size={12}
            tintColorClassName="accent-foreground-muted"
          />
        </View>
        {compact ? null : (
          <Text numberOfLines={3} className="text-sm leading-5 font-t3-bold text-foreground">
            {title}
          </Text>
        )}
        {compact ? (
          <Text className="text-[11px] tabular-nums text-foreground-muted">
            {[model, started, chatKey ? null : "No chat linked yet"].filter(Boolean).join(" · ")}
          </Text>
        ) : (
          <View className="flex-row flex-wrap items-center gap-1.5">
            {badges}
            {chat.role ? (
              <Text className={cn(pill, quietPill, "capitalize")}>{chat.role}</Text>
            ) : null}
            {model ? <Text className={cn(pill, quietPill)}>{model}</Text> : null}
            {started ? (
              <Text className="text-[11px] tabular-nums text-foreground-muted">{started}</Text>
            ) : null}
            {chatKey ? null : (
              <Text className="text-[11px] text-foreground-muted">No chat linked yet</Text>
            )}
          </View>
        )}
      </Pressable>
      {children}
    </View>
  );
}

/** One task can hold several chats, so its turn or thread tells them apart. */
const chatRowKey = ({ taskId, turnId, threadId }: UnifiedIncidentChat) =>
  `chat:${taskId}:${turnId ?? threadId ?? ""}`;

const MAX_CHATS = 5;
const FOLDED_CHATS = 4;

interface Stop {
  readonly key: string;
  readonly active: boolean;
  readonly relation?: Relation;
  readonly node: ReactNode;
}

/** Who is on it: one commander, the fixes it raised, and the chats folded into it, live ones first. */
function coordinationRows({
  incident,
  environmentId,
  nowMs,
  expanded,
  onExpand,
}: {
  incident: UnifiedIncident;
  environmentId: EnvironmentId;
  nowMs: number;
  expanded: boolean;
  onExpand: () => void;
}): RoomRow[] {
  const { commander, supporting, activeFix, secondaryFixes, commanderIsActiveFix } =
    buildIncidentGraphTopology(incident);
  const chats = [...supporting].sort((a, b) => Number(b.active) - Number(a.active));
  const live = chats.filter(({ active }) => active).length;
  // A live responder is never folded away.
  const folded = Math.max(FOLDED_CHATS, live);
  const folds = chats.length > Math.max(MAX_CHATS, live);
  const shown = folds && !expanded ? chats.slice(0, folded) : chats;
  const fixes = activeFix ? [activeFix, ...secondaryFixes] : secondaryFixes;
  const shared = { incident, environmentId, nowMs };
  const ownFix = commanderIsActiveFix ? activeFix : null;
  const stops: Stop[] = [
    {
      key: "commander",
      active: commander.active,
      node: (
        <ChatCard
          {...shared}
          label={ownFix ? "Incident Commander · Active fix" : "Incident Commander"}
          chat={commander}
          badges={ownFix ? <FixBadges fix={ownFix} /> : null}
        >
          {ownFix ? <FixProgress rail fix={ownFix} incident={incident} /> : null}
        </ChatCard>
      ),
    },
    ...(activeFix
      ? []
      : [
          {
            key: "no-fix",
            active: false,
            node: (
              <View className="rounded-2xl border border-dashed border-border p-3">
                <Text className="text-[13px] text-foreground-muted">
                  {fixes.length
                    ? "No active fix running"
                    : incident.status === "recovered"
                      ? "No fix task was spawned"
                      : "No fix task spawned yet"}
                </Text>
              </View>
            ),
          },
        ]),
    ...fixes.flatMap((fix): Stop[] => [
      ...(fix === ownFix
        ? []
        : [
            {
              key: `fix:${fix.taskId}`,
              active: fix.active,
              relation: "Repaired by" as const,
              node: (
                <ChatCard
                  {...shared}
                  label={fix === activeFix ? "Active fix" : "Other fix"}
                  chat={fix}
                  badges={<FixBadges fix={fix} />}
                >
                  <FixProgress rail={fix === activeFix} fix={fix} incident={incident} />
                </ChatCard>
              ),
            },
          ]),
      ...(fix.audit
        ? [
            {
              key: `audit:${fix.taskId}:${fix.audit.taskId}`,
              active: fix.audit.active,
              relation: "Audited by" as const,
              node: <ChatCard {...shared} label="Post-hoc audit" chat={fix.audit} />,
            },
          ]
        : []),
    ]),
    ...shown.map((chat, index): Stop => ({
      key: chatRowKey(chat),
      active: chat.active,
      ...(index ? {} : { relation: "Folded into commander" as const }),
      node: <ChatCard {...shared} compact label="Folded chat" chat={chat} />,
    })),
    ...(folds
      ? [
          {
            key: "fold",
            active: false,
            node: (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                className="min-h-[44px] flex-row items-center gap-1.5 rounded-2xl border border-dashed border-border px-3 active:bg-secondary"
                onPress={onExpand}
              >
                <SymbolView
                  name={expanded ? "chevron.up" : "chevron.down"}
                  size={11}
                  tintColorClassName="accent-foreground-muted"
                />
                <Text className="text-[13px] font-t3-medium text-foreground-muted">
                  {expanded ? "Show fewer chats" : `${chats.length - folded} more folded chats`}
                </Text>
              </Pressable>
            ),
          },
        ]
      : []),
  ];
  const summary = [
    chats.length ? `${plural(chats.length, "chat")} folded into one commander` : "One commander",
    fixes.length ? plural(fixes.length, "fix", "fixes") : "no fix yet",
  ].join(", ");
  return [
    {
      key: "title:coordination",
      type: "title",
      gap: "section",
      node: <SectionTitle title="Who is on it" note={summary} />,
    },
    ...stops.map(({ key, active, relation, node }, index): RoomRow => ({
      key,
      type: key.startsWith("chat:") ? "chat" : "stop",
      gap: index ? "none" : "row",
      node: (
        <TopologyNode
          active={active}
          relation={relation}
          first={index === 0}
          last={index === stops.length - 1}
        >
          {node}
        </TopologyNode>
      ),
    })),
  ];
}

const customerTone: Record<string, Tone> = {
  stalled: "critical",
  recovering: "attention",
  green: "live",
};

const DETECTOR_PREVIEW = 6;

function CustomerRow({ customer, nowMs }: { customer: UnifiedAffectedCustomer; nowMs: number }) {
  const [expanded, setExpanded] = useState(false);
  const { detectors } = customer;
  const shown = expanded ? detectors : detectors.slice(0, DETECTOR_PREVIEW);
  return (
    <View className="gap-1.5 p-3">
      <View className="flex-row items-center gap-2">
        <Text className="min-w-0 flex-1 text-sm font-t3-bold text-foreground">
          {customer.customer}
        </Text>
        <Text className={cn(pill, tonePill[customerTone[customer.status] ?? "neutral"])}>
          {formatDetectorName(customer.status)}
        </Text>
      </View>
      {detectors.length ? (
        <View className="flex-row flex-wrap items-center gap-1.5">
          {shown.map(({ detector, region }) => (
            <Text key={`${detector}:${region ?? ""}`} className={cn(pill, quietPill)}>
              {[formatDetectorName(detector), region].filter(Boolean).join(" · ")}
            </Text>
          ))}
          {detectors.length > DETECTOR_PREVIEW ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              hitSlop={12}
              className="active:opacity-60"
              onPress={() => setExpanded(!expanded)}
            >
              <Text className="text-[11px] font-t3-bold text-foreground">
                {expanded ? "Show fewer" : `+${detectors.length - DETECTOR_PREVIEW} more`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <Text className="text-xs tabular-nums text-foreground-muted">
        {`First seen ${formatIncidentTimePt(customer.firstSeenAt, nowMs)} · ${plural(customer.alertCount, "alert")}`}
      </Text>
    </View>
  );
}

function customerRows({ affectedCustomers, platform }: UnifiedIncident, nowMs: number): RoomRow[] {
  const customers = sortAffectedCustomers(affectedCustomers);
  return [
    {
      key: "title:customers",
      type: "title",
      gap: "section",
      node: <SectionTitle title="Affected customers" count={customers.length} />,
    },
    ...(customers.length
      ? customers.map((customer, index): RoomRow => ({
          key: `customer:${customer.customer}`,
          type: "customer",
          gap: index ? "none" : "row",
          node: (
            <CardSlice index={index} count={customers.length}>
              <CustomerRow customer={customer} nowMs={nowMs} />
            </CardSlice>
          ),
        }))
      : [
          {
            key: "customers:none",
            type: "note",
            node: (
              <View className="rounded-2xl border border-border bg-card p-3">
                <RoomNote>
                  {platform
                    ? "This is a platform-level incident. Its impact is not attributed to individual customers yet."
                    : "No individual customers attributed yet. Tracking platform-level signals."}
                </RoomNote>
              </View>
            ),
          },
        ]),
  ];
}

const reconnecting: RoomRow = {
  key: "stale",
  type: "note",
  gap: "section",
  node: <RoomNote warning>Reconnecting to the Factory. This is the last known state.</RoomNote>,
};

/** Other servers can hold incidents this page cannot list, so it says how many did not answer. */
const coverageGap = (uncovered: number): RoomRow[] =>
  uncovered
    ? [
        {
          key: "uncovered",
          type: "note",
          gap: "section",
          node: (
            <RoomNote warning>
              {`${plural(uncovered, "connected Factory", "connected Factories")} gave no incident report. Other incidents may be missing here.`}
            </RoomNote>
          ),
        },
      ]
    : [];

/** One incident: how bad it is, how its own production is doing, who is fixing it, who it hit. */
function IncidentCommand({
  located,
  items,
  feeds,
  lead,
  onSelect,
}: {
  located: LocatedUnifiedIncident;
  items: readonly LocatedUnifiedIncident[];
  feeds: readonly IncidentFeedEntry[];
  lead: readonly RoomRow[];
  onSelect: (incidentId: string | undefined) => void;
}) {
  const { environmentId, production, stale } = located;
  const clock = clockOf(feeds, located);
  const controls = useIncidentControls(located, clock);
  const [listed, setListed] = useState(false);
  const [chatsExpanded, setChatsExpanded] = useState(false);
  const { incident } = controls;
  const nowMs = Date.parse(located.serverTime);
  const pick = (id: string | undefined) => {
    setListed(false);
    onSelect(id);
  };
  const rows: RoomRow[] = [
    ...lead,
    ...(stale ? [reconnecting] : []),
    ...(items.length > 1 || incident.status === "recovered"
      ? [
          {
            key: "switcher",
            type: "switcher",
            node: (
              <IncidentSwitcher
                items={items}
                selectedId={incident.id}
                listed={listed}
                onList={() => setListed(!listed)}
                onPick={pick}
              />
            ),
          },
        ]
      : []),
    ...(listed ? incidentListRows(items, feeds, incident.id, pick) : []),
    {
      key: "status",
      type: "status",
      gap: "section",
      node: (
        <IncidentStatusCard
          environmentId={environmentId}
          stale={stale}
          clock={clock}
          controls={controls}
          onControl={() => onSelect(incident.id)}
        />
      ),
    },
    {
      key: "title:vitals",
      type: "title",
      gap: "section",
      node: <SectionTitle title="Production vitals" />,
    },
    {
      key: "vitals",
      type: "vitals",
      node: <ProductionVitals production={production} clock={clock} disconnected={stale} />,
    },
    ...coordinationRows({
      incident,
      environmentId,
      nowMs,
      expanded: chatsExpanded,
      onExpand: () => setChatsExpanded(!chatsExpanded),
    }),
    ...customerRows(incident, nowMs),
  ];
  return <RoomList rows={rows} />;
}

/** "All clear" is a claim about production, so only a fresh, complete healthy report earns it. */
function NoActiveIncident({
  clear,
  verified,
  status,
}: {
  clear: boolean;
  verified: boolean;
  status: ProductionHealthSnapshot["status"];
}) {
  return (
    <View
      accessible
      accessibilityLiveRegion="polite"
      className="items-center gap-2 rounded-2xl border border-border bg-card px-5 py-8"
    >
      <SymbolView
        name={clear ? "checkmark.shield" : "exclamationmark.triangle"}
        size={28}
        tintColorClassName={
          clear ? "accent-adaptive-emerald-700-300" : "accent-adaptive-amber-700-300"
        }
      />
      <Text className="text-center text-[15px] font-t3-bold text-foreground">
        {clear ? "All clear. Production is healthy." : "No active incidents reported"}
      </Text>
      {clear ? null : (
        <Text className="text-center text-[13px] leading-[18px] text-foreground-muted">
          {!verified || status === "unknown"
            ? "Production status is not verified. This is the last known report."
            : `Production still reports ${status}. No incident is open for it yet.`}
        </Text>
      )}
    </View>
  );
}

function overviewVitals(
  feeds: readonly IncidentFeedEntry[],
  health: ReturnType<typeof productionOverviewState>["health"],
): RoomRow[] {
  if (!health) return [];
  const source = feeds.find(({ feed }) => feed.production === health.production);
  return [
    {
      key: "title:vitals",
      type: "title",
      gap: "section",
      node: <SectionTitle title="Production vitals" />,
    },
    {
      key: "vitals",
      type: "vitals",
      node: (
        <ProductionVitals
          production={health.production}
          clock={clockOf(feeds, health)}
          disconnected={source?.status === "stale"}
        />
      ),
    },
  ];
}

/** Production's health and the last day, while no incident is open or the linked one is gone. */
function Overview({
  items,
  recent,
  missing,
  lead,
  onSelect,
}: {
  items: readonly LocatedUnifiedIncident[];
  recent: IncidentRoom;
  /** A link asked for an incident no Factory knows. */
  missing: boolean;
  lead: readonly RoomRow[];
  onSelect: (incidentId: string | undefined) => void;
}) {
  const { feeds, uncovered, loading } = recent;
  const { health, verified, clear } = productionOverviewState(
    feeds,
    uncovered.length + Number(loading),
  );
  const open = items.some(({ incident }) => incident.status !== "recovered");
  const rows: RoomRow[] = [
    ...lead,
    ...(feeds.some(({ status }) => status !== "live") ? [reconnecting] : []),
    ...coverageGap(uncovered.length),
    ...(missing
      ? [
          {
            key: "missing",
            type: "missing",
            gap: "section" as const,
            node: (
              <View className="gap-2 rounded-2xl border border-border bg-card p-3.5">
                <RoomNote>
                  This incident is no longer available. It may have been closed or removed.
                </RoomNote>
                <Button label="All incidents" size="compact" onPress={() => onSelect(undefined)} />
              </View>
            ),
          },
        ]
      : []),
    ...(open
      ? []
      : [
          {
            key: "quiet",
            type: "quiet",
            gap: "section" as const,
            node: (
              <NoActiveIncident
                clear={clear}
                verified={verified}
                status={health?.production.status ?? "unknown"}
              />
            ),
          },
        ]),
    ...overviewVitals(feeds, health),
    {
      key: "title:incidents",
      type: "title",
      gap: "section",
      node: <SectionTitle title={open ? "Incidents" : "Last 24 hours"} count={items.length} />,
    },
    ...(items.length
      ? incidentListRows(items, feeds, undefined, onSelect)
      : [
          {
            key: "incidents:none",
            type: "note",
            node: <RoomNote>No recent incidents.</RoomNote>,
          },
        ]),
  ];
  return <RoomList rows={rows} />;
}

/**
 * The War Room while a Factory is connected. It shows the incident a link asked for, else the
 * loudest open one, else production's health and the last day. While a Factory has no feed to
 * give, only the emergency room is complete, so that stands in with a word about the gap.
 */
export function UnifiedIncidentCommand({
  requestedId,
  aliasId,
  aliasTaskId,
  lead,
  onSelect,
}: {
  /** The incident, task or chat task a link asked for. */
  requestedId: string | undefined;
  /** The pager's own id for the same incident, when the link carried a pager generation. */
  aliasId: string | undefined;
  /** The Factory task the pager names for it, which finds the outage that absorbed it. */
  aliasTaskId: string | undefined;
  lead: readonly RoomRow[];
  onSelect: (incidentId: string | undefined) => void;
}) {
  const recent = useAtomValue(recentRoomAtom);
  const listed = selectUnifiedIncidents(recent.feeds);
  const request = { items: listed, requestedId, aliasId };
  const lookupId = !recent.loading && recent.feeds.length ? unifiedIncidentLookupId(request) : null;
  const lookup = useAtomValue(lookupId === null ? noLookupAtom : lookupRoomAtom(lookupId));
  const { selected, missing, hasUncoveredGap } = resolveUnifiedIncidentSelection({
    ...request,
    lookupItems: selectUnifiedIncidents(lookup.feeds),
    loading: recent.loading || lookup.loading,
    uncovered: !recent.feeds.length || recent.uncovered.length > 0,
  });
  if (selected) {
    const isListed = listed.some(({ incident }) => incident.id === selected.incident.id);
    return (
      <IncidentCommand
        key={`${selected.environmentId}:${selected.incident.id}:${selected.incident.generation}`}
        located={selected}
        items={isListed ? listed : [selected, ...listed]}
        feeds={[...recent.feeds, ...lookup.feeds]}
        lead={[...lead, ...coverageGap(recent.uncovered.length)]}
        onSelect={onSelect}
      />
    );
  }
  if ((requestedId || !recent.feeds.length) && (recent.loading || lookup.loading))
    return (
      <RoomList
        rows={[
          ...lead,
          {
            key: "loading",
            type: "note",
            gap: "section",
            node: <RoomNote>{requestedId ? "Loading incident…" : "Loading incidents…"}</RoomNote>,
          },
        ]}
      />
    );
  if (hasUncoveredGap)
    return (
      <EmergencyRoom
        focus={aliasId ?? requestedId}
        focusTaskId={aliasTaskId}
        lead={[
          ...lead,
          // Without any feed this room is the whole answer, not a stand-in for part of one.
          ...(recent.feeds.length ? coverageGap(recent.uncovered.length) : []),
          ...overviewVitals(recent.feeds, productionOverviewState(recent.feeds).health),
        ]}
      />
    );
  return (
    <Overview items={listed} recent={recent} missing={missing} lead={lead} onSelect={onSelect} />
  );
}
