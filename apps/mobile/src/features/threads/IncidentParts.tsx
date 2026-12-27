// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useNavigation } from "@react-navigation/native";
import {
  incidentActiveFix,
  incidentAlertsLabel,
  incidentCommanderThread,
  incidentCustomersLabel,
  incidentDowntimeMs,
  incidentFixStageLabel,
  incidentFixThread,
  type FleetIncident,
} from "@t3tools/client-runtime/state/factory-board";
import { watchClock } from "@t3tools/client-runtime/state/war-room";
import type { FactoryIncident, FactoryIncidentFix } from "@t3tools/contracts/factory";
import { Pressable } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { useVisibleSecondClock } from "./use-visible-second-clock";

/** How long, how many customers, how many alerts. Only an outage still running follows the clock. */
export function IncidentFacts({ incident }: { incident: FactoryIncident }) {
  const now = useVisibleSecondClock(incident.recoveredAt === null);
  const facts = [
    `Down ${watchClock(incidentDowntimeMs(incident, now))}`,
    incidentCustomersLabel(incident),
    incidentAlertsLabel(incident),
  ];
  return (
    <Text className="shrink text-xs tabular-nums text-foreground-muted">
      {facts.filter((fact) => fact !== null).join(" · ")}
    </Text>
  );
}

/** The repair Factory is pushing now: which one, how far along, and the way to its chat. */
export function IncidentFix({ fix, onPress }: { fix: FactoryIncidentFix; onPress: () => void }) {
  const stage = incidentFixStageLabel(fix.stage);
  const number = fix.delivery?.prNumber;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Fix: ${fix.title}. ${stage}. Open it`}
      className="min-h-[44px] flex-row items-center gap-1.5 active:opacity-60"
      onPress={onPress}
    >
      <SymbolView name="hammer" size={14} tintColorClassName="accent-foreground-muted" />
      <Text className="text-xs font-t3-bold text-foreground">Fix · {stage}</Text>
      <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
        {number ? `#${number} ${fix.title}` : fix.title}
      </Text>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}

/** Where an outage's card leads. Before a chat exists, its task is the nearest thing to open. */
export function useIncidentLinks({ environmentId, incident }: FleetIncident) {
  const navigation = useNavigation();
  const openThread = useOpenLinkedThread();
  const chat = incidentCommanderThread(incident, environmentId);
  const fix = incidentActiveFix(incident);
  const openTask = (taskId: string) =>
    navigation.navigate("TaskGraph", { environmentId, nodeId: taskId, explicit: true });
  const openFactory = () => openTask(incident.id);
  return {
    chat,
    fix,
    openFactory,
    openChat: () => (chat ? openThread(chat) : openFactory()),
    openFix: () => {
      if (!fix) return;
      const ref = incidentFixThread(fix, environmentId);
      if (ref) openThread(ref);
      else openTask(fix.taskId);
    },
  };
}
