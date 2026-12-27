// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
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
  incidentAlarmTarget,
  incidentIsCalm,
  incidentStatusLabel,
  incidentSummary,
  incidentThreadKeys,
  overrideMutations,
  taskThreadKeys,
  turnThread,
  type FleetIncident,
  type FleetMessAlert,
} from "@t3tools/client-runtime/state/factory-board";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { landmark } from "@t3tools/client-runtime/state/task-graph";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FactoryFounderOverride, FactoryTaskSnapshot } from "@t3tools/contracts/factory";
import { useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { cn } from "../../lib/cn";
import { useQuietThreadShell } from "../../state/entities";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { IncidentFacts, IncidentFix, useIncidentLinks } from "./IncidentParts";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { TurnProgress } from "./FactoryTurns";
import { useFactoryAction } from "./useFactoryAction";
import { useVisibleSecondClock } from "./use-visible-second-clock";

type AlarmTarget = Parameters<typeof alarmLabel>[0];

function Alarm({ task }: { task: AlarmTarget }) {
  const now = useVisibleSecondClock(task.alarmState === "armed");
  const label = alarmLabel(task, now);
  return label ? (
    <Text className="shrink text-xs font-t3-medium tabular-nums text-danger-foreground">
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
  const canOperate = useEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope);
  const updateMetadata = useAtomCommand(threadEnvironment.updateMetadata, { reportFailure: false });
  const ring = thread?.ring;
  if (!ring) return null;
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
        </View>
        {thread.title !== taskTitle ? (
          <Text numberOfLines={2} className="text-sm font-t3-medium">
            {thread.title}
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

function Emergency({
  environmentId,
  task,
  ringKeys,
  close,
}: {
  environmentId: EnvironmentId;
  task: FactoryTaskSnapshot;
  ringKeys: readonly string[];
  close: () => void;
}) {
  const navigation = useNavigation();
  const phase = emergencyPhaseLabel(task);
  return (
    <View className="gap-1 border-b border-border px-2 py-2">
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Open Incident Command"
        className="min-h-[44px] gap-2 active:opacity-60"
        onPress={() => {
          close();
          navigation.navigate("CustomerWatch", { incidentId: task.id });
        }}
      >
        <View className="flex-row items-center gap-2">
          <Text numberOfLines={2} className="min-w-0 flex-1 text-sm font-t3-bold">
            {task.title}
          </Text>
          <SymbolView name="chevron.right" size={15} tintColorClassName="accent-foreground-muted" />
        </View>
        <View className="flex-row flex-wrap items-center gap-2">
          {phase ? (
            <Text className="text-xs font-t3-medium text-adaptive-amber-700-300">{phase}</Text>
          ) : null}
          <TurnProgress task={task} />
          <Alarm task={task} />
        </View>
      </Pressable>
      {ringKeys.map((key) => (
        <RingingThread key={key} ringKey={key} taskTitle={task.title} close={close} />
      ))}
      <DismissAlert environmentId={environmentId} taskId={task.id} title={task.title} />
    </View>
  );
}

/** One outage, with every fire Factory folded into it. */
function Incident({
  entry,
  ringKeys,
  close,
}: {
  entry: FleetIncident;
  ringKeys: readonly string[];
  close: () => void;
}) {
  const navigation = useNavigation();
  const { environmentId, incident } = entry;
  const { fix, openFix } = useIncidentLinks(entry);
  return (
    <View className="gap-1 border-b border-border px-2 py-2">
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Open Incident Command"
        className="min-h-[44px] gap-2 active:opacity-60"
        onPress={() => {
          close();
          navigation.navigate("CustomerWatch", { incidentId: incident.id });
        }}
      >
        <View className="flex-row items-center gap-2">
          <Text numberOfLines={2} className="min-w-0 flex-1 text-sm font-t3-bold">
            {incident.title}
          </Text>
          <SymbolView name="chevron.right" size={15} tintColorClassName="accent-foreground-muted" />
        </View>
        <View className="flex-row flex-wrap items-center gap-2">
          <Text
            className={cn(
              "text-xs font-t3-medium",
              !ringKeys.length && incidentIsCalm(incident)
                ? "text-adaptive-amber-700-300"
                : "text-danger-foreground",
            )}
          >
            {incidentStatusLabel(incident.status)}
          </Text>
          <IncidentFacts incident={incident} />
          <Alarm task={incidentAlarmTarget(incident)} />
        </View>
      </Pressable>
      {fix ? (
        <IncidentFix
          fix={fix}
          onPress={() => {
            close();
            openFix();
          }}
        />
      ) : null}
      {ringKeys.map((key) => (
        <RingingThread key={key} ringKey={key} taskTitle={incident.title} close={close} />
      ))}
      <DismissAlert environmentId={environmentId} taskId={incident.id} title={incident.title} />
    </View>
  );
}

function AlertGroup({
  count,
  standalone,
  ringing,
  calm: summaryCalm,
  alarm: summaryAlarm,
  label: summaryLabel,
  children,
}: {
  count: number;
  standalone: readonly string[];
  ringing: boolean;
  calm: boolean;
  alarm: AlarmTarget | undefined;
  /** What every alert has in common, shown while no alarm is pending. */
  label: string | null;
  children: (close: () => void) => ReactNode;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const close = () => setExpanded(false);
  const calm = !ringing && summaryCalm;
  const alarm = ringing ? undefined : summaryAlarm;
  const label = ringing ? gt`Ringing` : summaryLabel;
  const now = useVisibleSecondClock(alarm?.alarmState === "armed");
  const tone = calm ? "text-adaptive-amber-700-300" : "text-danger-foreground";
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        className={cn(
          "min-h-[44px] flex-row items-center gap-2 rounded-xl px-3 active:opacity-60",
          calm ? "bg-adaptive-amber-700-300/10" : "bg-danger-foreground/10",
        )}
        onPress={() => setExpanded(!expanded)}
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
        {alarm || label ? (
          <Text numberOfLines={1} className={cn("text-xs font-t3-medium tabular-nums", tone)}>
            {alarm ? compactAlarmLabel(alarm, now) : label}
          </Text>
        ) : null}
        <SymbolView
          name={expanded ? "chevron.down" : "chevron.right"}
          size={14}
          tintColorClassName={calm ? "accent-adaptive-amber-700-300" : "accent-danger-foreground"}
        />
      </Pressable>
      {expanded ? (
        <ScrollView className="max-h-64" nestedScrollEnabled>
          {standalone.map((key) => (
            <RingingThread key={key} ringKey={key} close={close} />
          ))}
          {children(close)}
        </ScrollView>
      ) : null}
    </View>
  );
}

function Emergencies({
  entries,
  rings,
}: {
  entries: ReturnType<typeof fleetEmergencies>;
  rings: ReadonlyMap<string, string>;
}) {
  const { alerts, standalone } = groupRings(entries, rings, taskThreadKeys);
  const { calm, alarm, phase } = emergencySummary(entries);
  return (
    <AlertGroup
      count={entries.length + standalone.length}
      standalone={standalone}
      ringing={rings.size > 0}
      calm={calm}
      alarm={alarm}
      label={phase}
    >
      {(close) =>
        alerts.map(({ entry, ringKeys }) => (
          <Emergency key={entry.task.id} {...entry} ringKeys={ringKeys} close={close} />
        ))
      }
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
      standalone={standalone}
      ringing={rings.size > 0}
      calm={calm}
      alarm={alarm && incidentAlarmTarget(alarm)}
      label={statusLabel}
    >
      {(close) =>
        alerts.map(({ entry, ringKeys }) => (
          <Incident key={entry.incident.id} entry={entry} ringKeys={ringKeys} close={close} />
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
  const preview = summary?.trim() || blastRadius?.trim();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[title, preview].filter(Boolean).join(". ")}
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
        const thread = turnThread(task, environmentId);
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
        {preview ? (
          <Text numberOfLines={2} className="text-xs">
            {preview}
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
          {alerts.map((alert) => (
            <MessAlert key={alert.task.id} row alert={alert} onOpen={() => setExpanded(false)} />
          ))}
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

export function FactoryHud() {
  const gt = useGT();
  const servers = useAtomValue(focusEnvironment.servers);
  const rings = useAtomValue(environmentThreadShells.ringsAtom);
  // Factory's own incidents replace the emergency tasks. Mixing the two would list a fire twice.
  const incidents = hasFactoryIncidentFeed(servers) ? fleetIncidents(servers) : null;
  const emergencies = incidents ? [] : fleetEmergencies(servers);
  const hasEmergencies = (incidents ?? emergencies).length > 0 || rings.size > 0;
  const overrides = fleetOverrides(servers);
  const messes = fleetMessReports(servers);
  const [showOverrides, setShowOverrides] = useState(false);
  if (showOverrides && !overrides.length) setShowOverrides(false);
  if (!hasEmergencies && !overrides.length && !messes.length) return null;
  const approval = gt`Founder override`;
  return (
    <View className="gap-1 px-3 pb-1">
      {!hasEmergencies ? null : incidents ? (
        <Incidents entries={incidents} rings={rings} />
      ) : (
        <Emergencies entries={emergencies} rings={rings} />
      )}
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
