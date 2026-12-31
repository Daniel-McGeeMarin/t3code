// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Incident Command copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import {
  alarmLabel,
  cleanEmergencyTitle,
  fleetEmergencies,
  incidentHeaderChatButtons,
  taskStateName,
} from "@t3tools/client-runtime/state/factory-board";
import type { FocusServer } from "@t3tools/client-runtime/state/focus";
import {
  applyOptimisticIncidentOverlay,
  buildIncidentGraphTopology,
  chatThreadRef,
  findUnifiedIncident,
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
  replicaParitySummary,
  selectProductionHealth,
  selectUnifiedIncidents,
  sortAffectedCustomers,
  type FixPipelineStep,
  type IncidentFeedEntry,
  type IncidentOptimisticOverlay,
  type LocatedUnifiedIncident,
  type PendingIncidentControl,
} from "@t3tools/client-runtime/state/incident-command";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  FactoryAlarmState,
  ProductionHealthSnapshot,
  UnifiedAffectedCustomer,
  UnifiedIncident,
  UnifiedIncidentChat,
  UnifiedIncidentFix,
  UnifiedIncidentStatus,
} from "@t3tools/contracts/factory";
import * as Atom from "effect/reactivity/Atom";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { focusEnvironment } from "../../state/focus";
import { PullRequestLink } from "./FactoryTurns";
import { useFactoryAction } from "./useFactoryAction";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { useVisibleSecondClock } from "./use-visible-second-clock";
import { amberPill, EmergencyRoom, emeraldPill, pill, quietPill } from "./WarRoom";

export interface IncidentRoom {
  readonly status: "loading" | "unsupported" | "unavailable" | "ready";
  readonly feeds: readonly IncidentFeedEntry[];
  /** Connected Factory servers that gave no feed, so nothing here speaks for them. */
  readonly uncovered: readonly FocusServer[];
  /** Where the search for a requested incident the feeds do not list stands. */
  readonly lookup: "none" | "loading" | "missing";
}

const incidentRoomAtom = Atom.family((requestedId: string) =>
  Atom.make((get): IncidentRoom => {
    const feeds: IncidentFeedEntry[] = [];
    const covered: FocusServer[] = [];
    const uncovered: FocusServer[] = [];
    const gaps = new Set<"loading" | "unsupported" | "unavailable">();
    for (const server of get(focusEnvironment.servers)) {
      if (!isFactoryIncidentServer(server)) continue;
      const { environmentId } = server;
      const read = readIncidentFeed(server, get(focusEnvironment.incidents({ environmentId })));
      if (typeof read === "string") {
        gaps.add(read);
        uncovered.push(server);
      } else {
        feeds.push(read);
        covered.push(server);
      }
    }
    if (!feeds.length)
      return {
        status: gaps.has("loading")
          ? "loading"
          : gaps.has("unavailable")
            ? "unavailable"
            : "unsupported",
        feeds,
        uncovered,
        lookup: "none",
      };
    if (!requestedId || findUnifiedIncident(selectUnifiedIncidents(feeds), requestedId))
      return { status: "ready", feeds, uncovered, lookup: "none" };
    let searching = false;
    const found: IncidentFeedEntry[] = [];
    for (const server of covered) {
      const read = readIncidentFeed(
        server,
        get(
          focusEnvironment.incident({
            environmentId: server.environmentId,
            incidentId: requestedId,
          }),
        ),
        { allowBoardSeed: false },
      );
      if (read === "loading") searching = true;
      else if (typeof read !== "string") found.push(read);
    }
    const resolved = findUnifiedIncident(selectUnifiedIncidents(found), requestedId);
    return {
      status: "ready",
      feeds: [...feeds, ...found],
      uncovered,
      lookup: resolved ? "none" : searching ? "loading" : "missing",
    };
  }),
);

/** The incident feed of every connected Factory server, plus one incident they do not list. */
export function useIncidentRoom(requestedId: string | undefined) {
  return useAtomValue(incidentRoomAtom(requestedId ?? ""));
}

const dangerPill = "bg-danger-foreground/15 text-danger-foreground";
const statusLook: Record<UnifiedIncidentStatus, { pill: string; dot: string; border: string }> = {
  stalled: {
    pill: "bg-danger-foreground text-screen",
    dot: "bg-danger-foreground",
    border: "border-danger-foreground/55",
  },
  degraded: {
    pill: amberPill,
    dot: "bg-adaptive-amber-700-300",
    border: "border-adaptive-amber-700-300/45",
  },
  contained: {
    pill: "bg-adaptive-sky-500-a25-400-a25 text-adaptive-sky-600-400",
    dot: "bg-adaptive-sky-600-400",
    border: "border-border",
  },
  recovered: { pill: emeraldPill, dot: "bg-adaptive-emerald-700-300", border: "border-border" },
};
const productionPill: Record<ProductionHealthSnapshot["status"], string> = {
  healthy: emeraldPill,
  degraded: amberPill,
  stalled: "bg-danger-foreground text-screen",
  unknown: quietPill,
};
const alarmPill: Record<FactoryAlarmState, string> = {
  none: quietPill,
  armed: amberPill,
  firing: "bg-danger-foreground text-screen",
  cancelled: quietPill,
  acked: quietPill,
};

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: ReactNode;
}) {
  return (
    <View className="gap-2.5">
      <View className="flex-row items-center gap-1.5">
        <Text accessibilityRole="header" className="text-[13px] font-t3-bold text-foreground">
          {title}
        </Text>
        {count === undefined ? null : (
          <Text className="text-[13px] tabular-nums text-foreground-muted">{count}</Text>
        )}
      </View>
      {children}
    </View>
  );
}

function SwitcherPill({
  label,
  detail,
  dot,
  selected,
  onPress,
}: {
  label: string;
  detail?: string;
  dot: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={detail ? `${label}, ${detail}` : label}
      accessibilityState={{ selected }}
      className={cn(
        "min-h-[44px] max-w-[260px] flex-row items-center gap-2 rounded-full border px-3.5 active:opacity-60",
        selected ? "border-foreground bg-secondary" : "border-border bg-card",
      )}
      onPress={onPress}
    >
      <View className={cn("size-2 rounded-full", dot)} />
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
}

function IncidentSwitcher({
  items,
  selectedId,
  allClear,
  onPick,
}: {
  items: readonly LocatedUnifiedIncident[];
  selectedId: string | undefined;
  /** Nothing is active, so there is an overview to go back to. */
  allClear: boolean;
  onPick: (id: string | null) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      className="-mx-4"
      contentContainerClassName="gap-2 px-4"
    >
      {allClear ? (
        <SwitcherPill
          label="Overview"
          dot={statusLook.recovered.dot}
          selected={false}
          onPress={() => onPick(null)}
        />
      ) : null}
      {items.map(({ incident }) => (
        <SwitcherPill
          key={incident.id}
          label={cleanEmergencyTitle(incident.title)}
          detail={incidentStatusLabel(incident.status)}
          dot={statusLook[incident.status].dot}
          selected={incident.id === selectedId}
          onPress={() => onPick(incident.id)}
        />
      ))}
    </ScrollView>
  );
}

function AlarmPill({
  alarmState,
  ringAt,
  serverTime,
  fetchedAtMs,
}: Pick<UnifiedIncident, "alarmState" | "ringAt"> & {
  serverTime: string;
  fetchedAtMs: number;
}) {
  const now = incidentServerNow(
    { serverTime, fetchedAtMs },
    useVisibleSecondClock(alarmState === "armed"),
  );
  const label = alarmLabel({ alarmState, alarmFireAt: ringAt }, now);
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

/** The only part of the header that ticks, so a running outage re-renders three numbers a second. */
function DowntimeClock({
  incident,
  serverTime,
  fetchedAtMs,
}: {
  incident: UnifiedIncident;
  serverTime: string;
  fetchedAtMs: number;
}) {
  const now = useVisibleSecondClock(incident.status !== "recovered");
  const { totalSeconds, timeToContainSeconds, timeToRecoverSeconds, ongoing } =
    incidentDowntimeMetrics(incident, now, { serverTimeIso: serverTime, fetchedAtMs });
  const total = formatIncidentClock(totalSeconds);
  return (
    <View className="gap-3">
      <View accessible accessibilityLabel={`Total downtime: ${total}`}>
        <Text className="text-[11px] text-foreground-muted">Total downtime</Text>
        <Text
          className={cn(
            "text-[34px] leading-[40px] font-t3-bold tabular-nums",
            ongoing && incident.status === "stalled" ? "text-danger-foreground" : "text-foreground",
          )}
        >
          {total}
        </Text>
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

function IncidentStatusCard({
  located,
  fetchedAtMs,
  onControl,
}: {
  located: LocatedUnifiedIncident;
  fetchedAtMs: number;
  /** Keeps this incident on screen when the control changes its rank among the others. */
  onControl: () => void;
}) {
  const { environmentId, serverTime, stale } = located;
  const openChat = useOpenLinkedThread();
  const { busy, readOnly, submit } = useFactoryAction(environmentId);
  const [alarmControl, setAlarmControl] = useState<PendingIncidentControl | null>(null);
  const [hudControl, setHudControl] = useState<PendingIncidentControl | null>(null);
  const [confirmContain, setConfirmContain] = useState(false);
  const reportedAlarm = `${located.incident.alarmState} ${located.incident.ringAt} ${located.incident.status}`;
  const reportedHud = String(located.incident.emergencyDismissedAt);
  if (alarmControl && isIncidentControlSettled(alarmControl, reportedAlarm, fetchedAtMs)) {
    setAlarmControl(null);
  }
  if (hudControl && isIncidentControlSettled(hudControl, reportedHud, fetchedAtMs)) {
    setHudControl(null);
  }
  const incident = applyOptimisticIncidentOverlay(
    applyOptimisticIncidentOverlay(located.incident, alarmControl?.overlay),
    hudControl?.overlay,
  );
  const servers = useAtomValue(focusEnvironment.servers);
  const { primary, secondary } = incidentHeaderChatButtons(incident, environmentId, servers);
  const pinned = incident.emergencyDismissedAt === null;
  const alarmOpen =
    incident.status !== "recovered" &&
    (incident.alarmState === "firing" || incident.alarmState === "armed");
  const disabled = busy || readOnly || stale;
  const apply = async (
    set: typeof setAlarmControl,
    before: string,
    input: Parameters<typeof submit>[0],
    overlay: Omit<IncidentOptimisticOverlay, "appliedAtMs">,
  ) => {
    if (stale) return;
    onControl();
    set({
      overlay: { ...overlay, appliedAtMs: Date.now() },
      before,
      acceptedAtMs: null,
    });
    const confirmed = await submit(input);
    const acceptedAtMs = Date.now();
    set((current) => (confirmed && current ? { ...current, acceptedAtMs } : null));
  };
  const facts = [
    `Started ${formatIncidentTimePt(incident.startedAt, Date.parse(serverTime))}`,
    incident.regions.join(", "),
    `${incident.alertCount} ${incident.alertCount === 1 ? "alert" : "alerts"}`,
  ].filter(Boolean);
  return (
    <View
      className={cn(
        "gap-3.5 rounded-2xl border bg-card p-3.5",
        statusLook[incident.status].border,
        stale && "opacity-75",
      )}
    >
      <View className="gap-2">
        <View className="flex-row flex-wrap items-center gap-1.5">
          <Text className={cn(pill, "font-t3-bold", statusLook[incident.status].pill)}>
            {incidentStatusLabel(incident.status)}
          </Text>
          {incident.stage === incident.status ? null : (
            <Text className={cn(pill, quietPill)}>{incidentStageLabel(incident.stage)}</Text>
          )}
          <AlarmPill
            alarmState={incident.alarmState}
            ringAt={incident.ringAt}
            serverTime={serverTime}
            fetchedAtMs={fetchedAtMs}
          />
          {stale ? <Text className="text-[11px] text-foreground-muted">Last known</Text> : null}
        </View>
        <Text className="text-[17px] leading-[22px] font-t3-bold text-foreground">
          {cleanEmergencyTitle(incident.title)}
        </Text>
        <Text className="text-xs tabular-nums text-foreground-muted">{facts.join(" · ")}</Text>
      </View>
      <DowntimeClock incident={incident} serverTime={serverTime} fetchedAtMs={fetchedAtMs} />
      <View className="gap-2">
        <Button
          label={primary?.label ?? "No chat linked yet"}
          icon="bubble.left"
          tone="primary"
          fullWidth
          disabled={!primary}
          onPress={() => primary && openChat(primary.ref)}
        />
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
                      const nowIso = new Date(
                        incidentServerNow({ serverTime, fetchedAtMs }, Date.now()),
                      ).toISOString();
                      void apply(
                        setAlarmControl,
                        reportedAlarm,
                        {
                          environmentId,
                          action: "alarm_action",
                          taskId: incident.id,
                          alarmAction: "cancel",
                          reason: "Contained and silenced from Incident Command",
                          expectedGeneration: incident.generation,
                        },
                        {
                          alarmState: "cancelled",
                          ringAt: null,
                          status: "contained",
                          containedAt: incident.containedAt ?? nowIso,
                        },
                      );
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
                  onPress={() => {
                    const ringAtMs =
                      incidentServerNow({ serverTime, fetchedAtMs }, Date.now()) +
                      SNOOZE_MINUTES * 60_000;
                    void apply(
                      setAlarmControl,
                      reportedAlarm,
                      {
                        environmentId,
                        action: "alarm_action",
                        taskId: incident.id,
                        alarmAction: "snooze",
                        minutes: SNOOZE_MINUTES,
                        reason: "Snoozed 15m from Incident Command",
                        expectedGeneration: incident.generation,
                      },
                      {
                        alarmState: "armed",
                        ringAt: new Date(ringAtMs).toISOString(),
                      },
                    );
                  }}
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
          onPress={() =>
            void apply(
              setHudControl,
              reportedHud,
              {
                environmentId,
                action: "dismiss_emergency",
                taskId: incident.id,
                dismissed: pinned,
                expectedGeneration: incident.generation,
              },
              {
                emergencyDismissedAt: pinned
                  ? new Date(
                      incidentServerNow({ serverTime, fetchedAtMs }, Date.now()),
                    ).toISOString()
                  : null,
              },
            )
          }
        />
        {stale ? (
          <Text className="text-xs text-foreground-muted">Controls paused while reconnecting.</Text>
        ) : null}
        {readOnly ? (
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
  tone,
  wide = false,
}: {
  label: string;
  value: string;
  detail?: string | undefined;
  tone?: string | false;
  wide?: boolean;
}) {
  return (
    <View
      accessible
      accessibilityLabel={[label, value, detail].filter(Boolean).join(", ")}
      className={cn(
        "flex-1 gap-0.5 rounded-xl bg-secondary px-3 py-2.5",
        wide ? "min-w-full" : "min-w-[45%]",
      )}
    >
      <Text numberOfLines={1} className="text-[11px] text-foreground-muted">
        {label}
      </Text>
      <Text
        numberOfLines={1}
        className={cn("text-[17px] font-t3-bold tabular-nums", tone || "text-foreground")}
      >
        {value}
      </Text>
      {detail ? (
        <Text numberOfLines={2} className="text-[11px] tabular-nums text-foreground-muted">
          {detail}
        </Text>
      ) : null}
    </View>
  );
}

function Freshness({
  observedAt,
  entry,
  stale,
}: {
  observedAt: string | null;
  entry: IncidentFeedEntry;
  stale: boolean;
}) {
  const now = useVisibleSecondClock(observedAt !== null);
  const serverNow = Date.parse(entry.feed.serverTime) + Math.max(0, now - entry.fetchedAtMs);
  const age = formatRelativeAge(observedAt, serverNow);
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

function ProductionVitals({ feeds }: { feeds: readonly IncidentFeedEntry[] }) {
  const production = selectProductionHealth(feeds)?.production;
  const entry = feeds.find(({ feed }) => feed.production === production);
  if (!production || !entry) return null;
  const { slowQueries, stalledRegions } = production;
  const slowest = [...slowQueries].sort((a, b) => b.durationSeconds - a.durationSeconds)[0];
  const parity = replicaParitySummary(production);
  return (
    <Section title="Production vitals">
      <View className="gap-2.5 rounded-2xl border border-border bg-card p-3">
        <View className="flex-row items-center gap-2">
          <Text
            className={cn(pill, "font-t3-bold uppercase", productionPill[production.status])}
          >{`Prod ${production.status}`}</Text>
          <Freshness
            observedAt={production.observedAt}
            entry={entry}
            stale={production.stale || entry.status === "stale"}
          />
        </View>
        <View className="flex-row flex-wrap gap-2">
          <Vital label="Running VMs" value={count(production.runningVms)} />
          <Vital label="Queued jobs" value={count(production.queuedJobs)} />
          <Vital
            label="Oldest queue wait"
            value={formatDurationSeconds(production.oldestQueueWaitSeconds)}
          />
          <Vital
            label="Slow DB queries"
            value={count(slowQueries.length)}
            detail={
              slowest && `${slowest.name} · ${formatDurationSeconds(slowest.durationSeconds)}`
            }
            tone={slowQueries.length > 0 && "text-adaptive-amber-700-300"}
          />
          <Vital
            label="Stalled regions"
            value={count(stalledRegions.length)}
            detail={stalledRegions.join(", ") || undefined}
            tone={stalledRegions.length > 0 && "text-danger-foreground"}
          />
          <Vital
            wide
            label="Replica parity"
            value={parity.label}
            detail={parity.detail}
            tone={
              parity.state === "drifted"
                ? "text-adaptive-amber-700-300"
                : parity.state === "converged" && "text-adaptive-emerald-700-300"
            }
          />
        </View>
      </View>
    </Section>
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

const liveDot = (active: boolean) =>
  active ? "bg-adaptive-emerald-700-300" : "bg-foreground-muted/40";

/** One stop on the coordination line: its dot, the line on to the next stop, and its card. */
function TopologyNode({
  active,
  first = false,
  last,
  children,
}: {
  active: boolean;
  first?: boolean;
  last: boolean;
  children: ReactNode;
}) {
  return (
    <View className="flex-row gap-2.5">
      <View className="w-2.5 items-center">
        <View className={cn("h-4 w-px", !first && "bg-border")} />
        <View className={cn("size-2.5 rounded-full", liveDot(active))} />
        {last ? null : <View className="w-px flex-1 bg-border" />}
      </View>
      <View className={cn("min-w-0 flex-1", !last && "pb-2.5")}>
        <View className="overflow-hidden rounded-2xl border border-border bg-card">{children}</View>
      </View>
    </View>
  );
}

function ChatHeader({
  label,
  chat,
  environmentId,
  children,
}: {
  label: string;
  chat: UnifiedIncidentChat;
  environmentId: EnvironmentId;
  children?: ReactNode;
}) {
  const openChat = useOpenLinkedThread();
  const ref = chatThreadRef(chat, environmentId);
  const model = formatModelBadge(chat.model);
  const title = cleanEmergencyTitle(chat.title);
  return (
    <Pressable
      accessibilityRole={ref ? "button" : "text"}
      accessibilityLabel={`${label}: ${title}, ${chat.active ? "live" : taskStateName[chat.state]}`}
      accessibilityHint={ref ? "Opens the chat" : undefined}
      disabled={!ref}
      className="min-h-[44px] gap-1.5 p-3 active:bg-secondary"
      onPress={() => ref && openChat(ref)}
    >
      <View className="flex-row items-center gap-2">
        <Text className="min-w-0 flex-1 text-[11px] font-t3-bold text-foreground-muted">
          {label}
        </Text>
        <Text
          className={cn(
            "text-[11px] font-t3-medium",
            chat.active ? "text-adaptive-emerald-700-300" : "text-foreground-muted",
          )}
        >
          {chat.active ? "Live" : taskStateName[chat.state]}
        </Text>
        {ref ? (
          <SymbolView name="chevron.right" size={12} tintColorClassName="accent-foreground-muted" />
        ) : null}
      </View>
      <Text numberOfLines={3} className="text-sm leading-5 font-t3-bold text-foreground">
        {title}
      </Text>
      <View className="flex-row flex-wrap items-center gap-1.5">
        {children}
        {chat.role ? <Text className={cn(pill, quietPill, "capitalize")}>{chat.role}</Text> : null}
        {model ? <Text className={cn(pill, quietPill)}>{model}</Text> : null}
      </View>
    </Pressable>
  );
}

function FixBadges({ fix }: { fix: UnifiedIncidentFix }) {
  return (
    <>
      <Text className={cn(pill, fix.stage === "blocked" ? dangerPill : quietPill)}>
        {fixStageLabel(fix.stage)}
      </Text>
      {fix.sev1FastPath ? <Text className={cn(pill, amberPill)}>SEV1 fast path</Text> : null}
    </>
  );
}

function FixProgress({ fix, incident }: { fix: UnifiedIncidentFix; incident: UnifiedIncident }) {
  return (
    <View className="gap-2.5 px-3 pb-3">
      {fix.repo ? (
        <Text numberOfLines={1} className="text-xs text-foreground-muted">
          {fix.repo}
        </Text>
      ) : null}
      <RemediationRail steps={fixPipelineSteps(fix, incident)} />
      <PullRequestLink task={fix} />
      {fix.review === "post_hoc" && !fix.audit ? (
        <Text className="text-xs text-foreground-muted">Audit follows after the fix ships.</Text>
      ) : null}
    </View>
  );
}

function ChatRow({
  chat,
  environmentId,
  detail,
}: {
  chat: UnifiedIncidentChat;
  environmentId: EnvironmentId;
  detail: string;
}) {
  const openChat = useOpenLinkedThread();
  const ref = chatThreadRef(chat, environmentId);
  const title = cleanEmergencyTitle(chat.title);
  return (
    <Pressable
      accessibilityRole={ref ? "button" : "text"}
      accessibilityLabel={`${title}, ${detail}`}
      accessibilityHint={ref ? "Opens the chat" : undefined}
      disabled={!ref}
      className="min-h-[44px] flex-row items-center gap-2 border-t border-border px-3 py-2 active:bg-secondary"
      onPress={() => ref && openChat(ref)}
    >
      <View className={cn("size-1.5 rounded-full", liveDot(chat.active))} />
      <Text numberOfLines={2} className="min-w-0 flex-1 text-[13px] text-foreground">
        {title}
      </Text>
      <Text className="text-[11px] text-foreground-muted">{detail}</Text>
      {ref ? (
        <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
      ) : null}
    </Pressable>
  );
}

const SUPPORTING_PREVIEW_COUNT = 3;

function SupportingChats({
  chats,
  environmentId,
}: {
  chats: readonly UnifiedIncidentChat[];
  environmentId: EnvironmentId;
}) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? chats : chats.slice(0, SUPPORTING_PREVIEW_COUNT);
  return (
    <>
      <Text className="p-3 text-[11px] font-t3-bold text-foreground-muted">
        {`Absorbed and supporting chats · ${chats.length}`}
      </Text>
      {shown.map((chat) => (
        <ChatRow
          key={chat.taskId}
          chat={chat}
          environmentId={environmentId}
          detail={chat.active ? "Live" : taskStateName[chat.state]}
        />
      ))}
      {chats.length > SUPPORTING_PREVIEW_COUNT ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          className="min-h-[44px] flex-row items-center gap-1.5 border-t border-border px-3 active:bg-secondary"
          onPress={() => setExpanded(!expanded)}
        >
          <SymbolView
            name={expanded ? "chevron.up" : "chevron.down"}
            size={11}
            tintColorClassName="accent-foreground-muted"
          />
          <Text className="text-[13px] font-t3-medium text-foreground-muted">
            {expanded ? "Show fewer" : `Show ${chats.length - SUPPORTING_PREVIEW_COUNT} more`}
          </Text>
        </Pressable>
      ) : null}
    </>
  );
}

function CoordinationTopology({ located }: { located: LocatedUnifiedIncident }) {
  const { incident, environmentId } = located;
  const { commander, supporting, activeFix, secondaryFixes, commanderIsActiveFix } =
    buildIncidentGraphTopology(incident);
  const audit = activeFix?.audit;
  const hasSupporting = supporting.length > 0;
  const hasSecondary = secondaryFixes.length > 0;
  return (
    <Section title="Coordination">
      <View>
        <TopologyNode
          first
          active={commander.active}
          last={commanderIsActiveFix && !audit && !hasSecondary && !hasSupporting}
        >
          <ChatHeader
            label={commanderIsActiveFix ? "Incident Commander · Active fix" : "Incident Commander"}
            chat={commander}
            environmentId={environmentId}
          >
            {commanderIsActiveFix && activeFix ? <FixBadges fix={activeFix} /> : null}
          </ChatHeader>
          {commanderIsActiveFix && activeFix ? (
            <FixProgress fix={activeFix} incident={incident} />
          ) : null}
        </TopologyNode>
        {commanderIsActiveFix ? null : (
          <TopologyNode
            active={activeFix?.active === true}
            last={!audit && !hasSecondary && !hasSupporting}
          >
            {activeFix ? (
              <>
                <ChatHeader label="Active fix" chat={activeFix} environmentId={environmentId}>
                  <FixBadges fix={activeFix} />
                </ChatHeader>
                <FixProgress fix={activeFix} incident={incident} />
              </>
            ) : (
              <Text className="p-3 text-[13px] text-foreground-muted">
                {hasSecondary ? "No active fix running." : "No fix linked yet."}
              </Text>
            )}
          </TopologyNode>
        )}
        {audit ? (
          <TopologyNode active={audit.active} last={!hasSecondary && !hasSupporting}>
            <ChatHeader label="Post-hoc audit" chat={audit} environmentId={environmentId} />
          </TopologyNode>
        ) : null}
        {hasSecondary ? (
          <TopologyNode active={secondaryFixes.some((fix) => fix.active)} last={!hasSupporting}>
            <Text className="p-3 text-[11px] font-t3-bold text-foreground-muted">
              {`Other fixes · ${secondaryFixes.length}`}
            </Text>
            {secondaryFixes.flatMap((fix) => [
              <ChatRow
                key={fix.taskId}
                chat={fix}
                environmentId={environmentId}
                detail={fixStageLabel(fix.stage)}
              />,
              ...(fix.audit
                ? [
                    <ChatRow
                      key={`audit:${fix.taskId}:${fix.audit.taskId}`}
                      chat={fix.audit}
                      environmentId={environmentId}
                      detail="Post-hoc audit"
                    />,
                  ]
                : []),
            ])}
          </TopologyNode>
        ) : null}
        {hasSupporting ? (
          <TopologyNode active={supporting.some((chat) => chat.active)} last>
            <SupportingChats chats={supporting} environmentId={environmentId} />
          </TopologyNode>
        ) : null}
      </View>
    </Section>
  );
}

const customerPill: Record<string, string> = {
  stalled: dangerPill,
  recovering: amberPill,
  green: emeraldPill,
};

function AffectedCustomers({
  customers,
  serverTime,
}: {
  customers: readonly UnifiedAffectedCustomer[];
  serverTime: string;
}) {
  return (
    <Section title="Affected customers" count={customers.length}>
      <View className="overflow-hidden rounded-2xl border border-border bg-card">
        {customers.length ? (
          sortAffectedCustomers(customers).map((customer, index) => (
            <View
              key={customer.customer}
              className={cn("gap-1.5 p-3", index > 0 && "border-t border-border")}
            >
              <View className="flex-row items-center gap-2">
                <Text className="min-w-0 flex-1 text-sm font-t3-bold text-foreground">
                  {customer.customer}
                </Text>
                <Text className={cn(pill, customerPill[customer.status] ?? quietPill)}>
                  {formatDetectorName(customer.status)}
                </Text>
              </View>
              <View className="flex-row flex-wrap gap-1.5">
                {customer.detectors.map(({ detector, region }) => (
                  <Text key={`${detector}:${region ?? ""}`} className={cn(pill, quietPill)}>
                    {region
                      ? `${formatDetectorName(detector)} · ${region}`
                      : formatDetectorName(detector)}
                  </Text>
                ))}
              </View>
              <Text className="text-xs tabular-nums text-foreground-muted">
                {`First seen ${formatIncidentTimePt(customer.firstSeenAt, Date.parse(serverTime))} · ${customer.alertCount} ${customer.alertCount === 1 ? "alert" : "alerts"}`}
              </Text>
            </View>
          ))
        ) : (
          <Text className="p-3 text-[13px] text-foreground-muted">
            No customer impact reported.
          </Text>
        )}
      </View>
    </Section>
  );
}

/** "All clear" is a claim about production, so only a fresh, complete healthy report earns it. */
function NoActiveIncident({
  feeds,
  uncoveredCount,
}: {
  feeds: readonly IncidentFeedEntry[];
  uncoveredCount: number;
}) {
  const { allLive, clear } = productionOverviewState(feeds, uncoveredCount);
  return (
    <View
      accessible
      accessibilityLiveRegion="polite"
      className="items-center gap-2 rounded-2xl border border-border bg-card px-5 py-8"
    >
      <SymbolView
        name={clear ? "checkmark.shield" : "eye"}
        size={28}
        tintColorClassName={
          clear ? "accent-adaptive-emerald-700-300" : "accent-adaptive-amber-700-300"
        }
      />
      <Text className="text-center text-[15px] font-t3-bold text-foreground">
        {clear ? "All clear" : "No active incidents"}
      </Text>
      <Text className="text-center text-[13px] leading-[18px] text-foreground-muted">
        {clear
          ? "No active incidents, and production reports healthy."
          : allLive
            ? "Production has not reported healthy. Check the vitals below."
            : "This is the last known report. Reconnect to verify it."}
      </Text>
    </View>
  );
}

function RecentIncidents({
  items,
  onPick,
}: {
  items: readonly LocatedUnifiedIncident[];
  onPick: (id: string) => void;
}) {
  return (
    <Section title="Last 24 hours" count={items.length}>
      <View className="overflow-hidden rounded-2xl border border-border bg-card">
        {items.length ? (
          items.map(({ incident, serverTime }, index) => {
            const nowMs = Date.parse(serverTime);
            const { totalSeconds } = incidentDowntimeMetrics(incident, nowMs);
            return (
              <Pressable
                key={incident.id}
                accessibilityRole="button"
                className={cn(
                  "min-h-[44px] flex-row items-center gap-2 p-3 active:bg-secondary",
                  index > 0 && "border-t border-border",
                )}
                onPress={() => onPick(incident.id)}
              >
                <View className={cn("size-2 rounded-full", statusLook[incident.status].dot)} />
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text numberOfLines={2} className="text-sm font-t3-medium text-foreground">
                    {cleanEmergencyTitle(incident.title)}
                  </Text>
                  <Text className="text-xs tabular-nums text-foreground-muted">
                    {`Down ${formatIncidentClock(totalSeconds)} · Recovered ${formatIncidentTimePt(incident.recoveredAt, nowMs)}`}
                  </Text>
                </View>
                <SymbolView
                  name="chevron.right"
                  size={12}
                  tintColorClassName="accent-foreground-muted"
                />
              </Pressable>
            );
          })
        ) : (
          <Text className="p-3 text-[13px] text-foreground-muted">No recent incidents.</Text>
        )}
      </View>
    </Section>
  );
}

/**
 * One incident at a time: how bad it is and for how long, what a person can do about it, how
 * production looks, who is on it, and who it reached.
 */
export function UnifiedIncidentCommand({
  room,
  requestedId,
  request,
}: {
  room: IncidentRoom;
  requestedId: string | undefined;
  /** The navigation that opened the room. A new one overrides an earlier pick. */
  request: unknown;
}) {
  const [picked, setPicked] = useState<{ request: unknown; id: string | null } | null>(null);
  const pick = (id: string | null) => setPicked({ request, id });
  const { feeds } = room;
  const items = selectUnifiedIncidents(feeds);
  const allClear = items.every(({ incident }) => incident.status === "recovered");
  const lead = allClear ? undefined : items[0];
  const choice = picked?.request === request ? picked : null;
  const selected = choice
    ? (findUnifiedIncident(items, choice.id ?? undefined) ?? lead)
    : requestedId
      ? findUnifiedIncident(items, requestedId)
      : lead;
  const unresolved = !choice && requestedId && !selected ? room.lookup : "none";
  const entry =
    selected &&
    feeds.find(
      ({ environmentId, feed }) =>
        environmentId === selected.environmentId && feed.incidents.includes(selected.incident),
    );
  return (
    <>
      {unresolved !== "none" || (selected && (items.length > 1 || allClear)) ? (
        <IncidentSwitcher
          items={items}
          selectedId={selected?.incident.id}
          allClear={allClear}
          onPick={pick}
        />
      ) : null}
      {selected && entry ? (
        <>
          <IncidentStatusCard
            key={`${selected.environmentId}:${selected.incident.id}:${selected.incident.generation}`}
            located={selected}
            fetchedAtMs={entry.fetchedAtMs}
            onControl={() => pick(selected.incident.id)}
          />
          <ProductionVitals feeds={feeds} />
          <CoordinationTopology key={"graph:" + selected.incident.id} located={selected} />
          <AffectedCustomers
            customers={selected.incident.affectedCustomers}
            serverTime={selected.serverTime}
          />
        </>
      ) : unresolved === "loading" ? (
        <Text className="text-sm text-foreground-muted">Loading incident…</Text>
      ) : unresolved === "missing" ? (
        <>
          <Text className="text-sm text-foreground-muted">
            This emergency is not in the incident feed. The Factory emergency list is below.
          </Text>
          <EmergencyRoom />
          <ProductionVitals feeds={feeds} />
        </>
      ) : (
        <>
          {fleetEmergencies(room.uncovered).length ? (
            <EmergencyRoom />
          ) : (
            <NoActiveIncident feeds={feeds} uncoveredCount={room.uncovered.length} />
          )}
          <ProductionVitals feeds={feeds} />
          <RecentIncidents items={items} onPick={pick} />
        </>
      )}
    </>
  );
}
