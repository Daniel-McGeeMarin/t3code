import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  alarmLabel,
  compactAlarmLabel,
  emergencyPhaseLabel,
  emergencySummary,
  fleetEmergencies,
  fleetIncidents,
  fleetOverrides,
  hasFactoryIncidentFeed,
  incidentAlarmTarget,
  incidentIsCalm,
  incidentStatusLabel,
  incidentSummary,
  overrideMutations,
  type FleetIncident,
} from "@t3tools/client-runtime/state/factory-board";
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
import { focusEnvironment } from "../../state/focus";
import { currentChat } from "./factoryRun";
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

function Emergency({
  environmentId,
  task,
  close,
}: {
  environmentId: EnvironmentId;
  task: FactoryTaskSnapshot;
  close: () => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const chat = currentChat(task, environmentId);
  const openChat = useOpenLinkedThread();
  const phase = emergencyPhaseLabel(task);
  return (
    <View className="gap-1 border-b border-border px-2 py-2">
      <Pressable
        accessibilityRole="button"
        accessibilityHint={chat ? gt`Open chat` : gt`Open in Factory`}
        className="min-h-[44px] gap-2 active:opacity-60"
        onPress={() => {
          close();
          if (chat) return openChat(chat);
          navigation.navigate("TaskGraph", { environmentId, nodeId: task.id, explicit: true });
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
      <DismissAlert environmentId={environmentId} taskId={task.id} title={task.title} />
    </View>
  );
}

/** One outage, with every fire Factory folded into it. */
function Incident({ entry, close }: { entry: FleetIncident; close: () => void }) {
  const gt = useGT();
  const { environmentId, incident } = entry;
  const { chat, fix, openChat, openFix } = useIncidentLinks(entry);
  return (
    <View className="gap-1 border-b border-border px-2 py-2">
      <Pressable
        accessibilityRole="button"
        accessibilityHint={chat ? gt`Open chat` : gt`Open in Factory`}
        className="min-h-[44px] gap-2 active:opacity-60"
        onPress={() => {
          close();
          openChat();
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
              incidentIsCalm(incident) ? "text-adaptive-amber-700-300" : "text-danger-foreground",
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
      <DismissAlert environmentId={environmentId} taskId={incident.id} title={incident.title} />
    </View>
  );
}

function AlertGroup({
  count,
  calm,
  alarm,
  label,
  children,
}: {
  count: number;
  calm: boolean;
  alarm: AlarmTarget | undefined;
  /** What every alert has in common, shown while no alarm is pending. */
  label: string | null;
  children: (close: () => void) => ReactNode;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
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
          {children(() => setExpanded(false))}
        </ScrollView>
      ) : null}
    </View>
  );
}

function Emergencies({ entries }: { entries: ReturnType<typeof fleetEmergencies> }) {
  const { calm, alarm, phase } = emergencySummary(entries);
  return (
    <AlertGroup count={entries.length} calm={calm} alarm={alarm} label={phase}>
      {(close) =>
        entries.map((entry) => <Emergency key={entry.task.id} {...entry} close={close} />)
      }
    </AlertGroup>
  );
}

function Incidents({ entries }: { entries: readonly FleetIncident[] }) {
  const { calm, alarm, statusLabel } = incidentSummary(entries);
  return (
    <AlertGroup
      count={entries.length}
      calm={calm}
      alarm={alarm && incidentAlarmTarget(alarm)}
      label={statusLabel}
    >
      {(close) =>
        entries.map((entry) => <Incident key={entry.incident.id} entry={entry} close={close} />)
      }
    </AlertGroup>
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
  // Factory's own incidents replace the emergency tasks. Mixing the two would list a fire twice.
  const incidents = hasFactoryIncidentFeed(servers) ? fleetIncidents(servers) : [];
  const emergencies = hasFactoryIncidentFeed(servers) ? [] : fleetEmergencies(servers);
  const overrides = fleetOverrides(servers);
  const [showOverrides, setShowOverrides] = useState(false);
  if (showOverrides && !overrides.length) setShowOverrides(false);
  if (!incidents.length && !emergencies.length && !overrides.length) return null;
  const approval = gt`Founder override`;
  return (
    <View className="gap-1 px-3 pb-1">
      {incidents.length ? <Incidents entries={incidents} /> : null}
      {emergencies.length ? <Emergencies entries={emergencies} /> : null}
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
