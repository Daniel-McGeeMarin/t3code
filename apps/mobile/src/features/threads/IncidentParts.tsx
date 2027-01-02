// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  cleanEmergencyTitle,
  incidentActiveFix,
  incidentAffectedCustomersSummary,
  incidentAlertsLabel,
  incidentChildChats,
  incidentCustomersLabel,
  incidentDowntimeMs,
  incidentFixStageLabel,
  incidentPrimaryChat,
  taskPrimaryChat,
  type EmergencyPhaseBadge,
  type FleetIncident,
  type IncidentChildChat,
} from "@t3tools/client-runtime/state/factory-board";
import type { FocusServer } from "@t3tools/client-runtime/state/focus";
import {
  chatThreadRef,
  formatDetectorName,
  sortAffectedCustomers,
} from "@t3tools/client-runtime/state/incident-command";
import { watchClock } from "@t3tools/client-runtime/state/war-room";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  FactoryIncident,
  FactoryIncidentFix,
  UnifiedIncident,
  UnifiedIncidentChat,
} from "@t3tools/contracts/factory";
import { useState } from "react";
import { Pressable, View, type LayoutChangeEvent } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { focusEnvironment } from "../../state/focus";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { useVisibleSecondClock } from "./use-visible-second-clock";

const phaseTone: Record<EmergencyPhaseBadge["tone"], { pill: string; surface: string }> = {
  critical: {
    pill: "bg-danger-foreground text-screen",
    surface: "border-danger-foreground/55 bg-danger-foreground/10",
  },
  hotfixing: {
    pill: "bg-adaptive-amber-700-300 text-screen",
    surface: "border-danger-foreground/45 bg-adaptive-amber-700-300/10",
  },
  calm: {
    pill: "bg-adaptive-amber-700-300/15 text-adaptive-amber-700-300",
    surface: "border-adaptive-amber-700-300/45 bg-adaptive-amber-700-300/5",
  },
  recovered: {
    pill: "bg-adaptive-emerald-700-300/15 text-adaptive-emerald-700-300",
    surface: "border-adaptive-emerald-700-300/45 bg-adaptive-emerald-700-300/5",
  },
};

/** The border and tint of an emergency's card. A ringing one is red whatever its phase. */
export function emergencySurface({ tone }: EmergencyPhaseBadge, ringing = false) {
  return cn("rounded-2xl border", phaseTone[ringing ? "critical" : tone].surface);
}

export function EmergencyPhasePill({ badge }: { badge: EmergencyPhaseBadge }) {
  return (
    <Text
      className={cn(
        "overflow-hidden rounded-full px-2 py-0.5 text-xs font-t3-bold",
        phaseTone[badge.tone].pill,
      )}
    >
      {badge.label}
    </Text>
  );
}

/** Which agent a chat belongs to, such as `Lead Commander` or `Active Fix`. */
export function EmergencyRolePill({ label }: { label: string }) {
  return (
    <Text
      numberOfLines={1}
      className="shrink-0 overflow-hidden rounded-full bg-secondary px-2 py-0.5 text-xs font-t3-bold text-foreground"
    >
      {label}
    </Text>
  );
}

/** Marks the one agent whose chat is open now. */
const currentChatSurface = "border-primary/45 bg-primary/15";

export function CurrentChatPill() {
  return (
    <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5">
      <View className="size-1.5 rounded-full bg-primary" />
      <Text className="text-xs font-t3-bold text-primary-text">Open now</Text>
    </View>
  );
}

/** Who the outage reached, worst hit first, by name. */
export function IncidentCustomers({ incident }: { incident: FactoryIncident }) {
  const summary = incidentAffectedCustomersSummary(incident, 2);
  if (!summary) return null;
  return (
    <View className="flex-row items-center gap-1.5">
      <SymbolView name="person.2" size={14} tintColorClassName="accent-foreground" />
      <Text
        numberOfLines={2}
        accessibilityLabel={`Affected customers: ${summary.names.join(", ")}${summary.overflow ? ` and ${summary.overflow} more` : ""}`}
        className="min-w-0 flex-1 text-sm font-t3-bold text-foreground"
      >
        {summary.label}
      </Text>
    </View>
  );
}

/** Everyone a card's summary leaves out, a press away. Nothing while the summary names them all. */
export function AllIncidentCustomers({ incident }: { incident: FactoryIncident }) {
  const [expanded, setExpanded] = useState(false);
  if (!incidentAffectedCustomersSummary(incident, 2)?.overflow) return null;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        className="min-h-[44px] flex-row items-center gap-1.5 active:opacity-60"
        onPress={() => setExpanded(!expanded)}
      >
        <SymbolView
          name={expanded ? "chevron.up" : "chevron.down"}
          size={12}
          tintColorClassName="accent-foreground-muted"
        />
        <Text className="text-xs font-t3-medium text-foreground-muted">
          {expanded ? "Hide affected customers" : "Show all affected customers"}
        </Text>
      </Pressable>
      {expanded
        ? sortAffectedCustomers(incident.affectedCustomers).map(({ customer, status }) => (
            <View key={customer} className="flex-row items-center gap-2 py-1">
              <Text className="min-w-0 flex-1 text-sm text-foreground">{customer}</Text>
              <Text className="text-xs text-foreground-muted">{formatDetectorName(status)}</Text>
            </View>
          ))
        : null}
    </View>
  );
}

/** How long, how many customers, how many alerts. Only an outage still running follows the clock. */
export function IncidentFacts({
  incident,
  hideCustomerCount = false,
}: {
  incident: FactoryIncident;
  /** The card already names the customers. */
  hideCustomerCount?: boolean;
}) {
  const now = useVisibleSecondClock(incident.recoveredAt === null);
  const facts = [
    `Down ${watchClock(incidentDowntimeMs(incident, now))}`,
    hideCustomerCount ? null : incidentCustomersLabel(incident),
    incidentAlertsLabel(incident),
  ];
  return (
    <Text className="shrink text-xs tabular-nums text-foreground-muted">
      {facts.filter((fact) => fact !== null).join(" · ")}
    </Text>
  );
}

function IncidentChatRow({
  icon,
  label,
  title,
  accessibilityLabel,
  urgent = false,
  selected = false,
  onPress,
  onLayout,
}: {
  icon: AppSymbolName;
  label: string;
  title: string;
  accessibilityLabel: string;
  urgent?: boolean;
  /** Its chat is the one open now. */
  selected?: boolean;
  onPress: () => void;
  onLayout?: ((event: LayoutChangeEvent) => void) | undefined;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected }}
      className={cn(
        "min-h-[44px] flex-row items-center gap-1.5 active:opacity-60",
        selected && cn("rounded-xl border px-2 py-1.5", currentChatSurface),
      )}
      onPress={onPress}
      onLayout={onLayout}
    >
      <SymbolView
        name={icon}
        size={14}
        tintColorClassName={urgent ? "accent-danger-foreground" : "accent-foreground-muted"}
      />
      <View
        className={cn("min-w-0 flex-1", selected ? "gap-0.5" : "flex-row items-center gap-1.5")}
      >
        <Text
          numberOfLines={1}
          className={cn(
            "text-xs font-t3-bold tabular-nums",
            urgent ? "text-danger-foreground" : "text-foreground",
          )}
        >
          {label}
        </Text>
        <Text
          numberOfLines={selected ? 2 : 1}
          className={cn(
            "text-xs",
            selected ? "text-foreground" : "min-w-0 flex-1 text-foreground-muted",
          )}
        >
          {title}
        </Text>
      </View>
      {selected ? (
        <CurrentChatPill />
      ) : (
        <SymbolView name="chevron.right" size={12} tintColorClassName="accent-foreground-muted" />
      )}
    </Pressable>
  );
}

/** The repair Factory is pushing now: which one, how far along, and the way to its chat. */
export function IncidentFix({ fix, onPress }: { fix: FactoryIncidentFix; onPress: () => void }) {
  const stage = incidentFixStageLabel(fix.stage);
  const number = fix.delivery?.prNumber;
  const title = cleanEmergencyTitle(fix.title);
  return (
    <IncidentChatRow
      icon="hammer"
      label={`Fix · ${stage}`}
      title={number ? `#${number} ${title}` : title}
      accessibilityLabel={`Fix: ${title}. ${stage}. Open it`}
      onPress={onPress}
    />
  );
}

const childIcon: Record<IncidentChildChat["kind"], AppSymbolName> = {
  active_fix: "hammer",
  fix: "hammer",
  audit: "eye",
  supporting: "flame",
};

/** A repair, audit, folded fire or earlier turn, beside the chat its card opens. */
export function IncidentChild({
  child,
  turn = false,
  onPress,
  onLayout,
}: {
  child: IncidentChildChat;
  /** An earlier turn of a lone emergency task, told apart by its turn number. */
  turn?: boolean;
  onPress: () => void;
  onLayout?: (event: LayoutChangeEvent) => void;
}) {
  const { roleLabel, title } = child;
  const staged = turn || child.kind === "active_fix" || child.kind === "fix";
  const role = staged ? `${roleLabel} · ${child.stageLabel}` : roleLabel;
  return (
    <IncidentChatRow
      icon={turn && child.kind === "supporting" ? "bubble.left" : childIcon[child.kind]}
      label={child.prNumber ? `${role} #${child.prNumber}` : role}
      title={title}
      accessibilityLabel={`${roleLabel}: ${title}. ${staged ? `${child.stageLabel}. ` : ""}${child.isCurrent ? "Open now" : `Open ${child.ref ? "its chat" : "its task"}`}`}
      urgent={child.blocked}
      selected={child.isCurrent}
      onPress={onPress}
      onLayout={onLayout}
    />
  );
}

/**
 * The chat of one row working an outage: its own, else the one its task links to. A linked chat
 * another row already names stays with that row.
 */
export function incidentRowChat(
  chat: Pick<UnifiedIncidentChat, "taskId" | "threadId" | "environmentId">,
  { coordination }: Pick<UnifiedIncident, "coordination">,
  environmentId: EnvironmentId,
  servers: readonly FocusServer[],
): ScopedThreadRef | null {
  const own = chatThreadRef(chat, environmentId);
  if (own) return own;
  const linked = taskPrimaryChat({ id: chat.taskId }, environmentId, servers);
  if (!linked) return null;
  const { commander, supporting, fixes } = coordination;
  const taken = [commander, ...supporting, ...fixes.flatMap((fix) => [fix, fix.audit])].some(
    (other) => {
      const ref = chatThreadRef(other, environmentId);
      return ref !== null && threadKey(ref) === threadKey(linked);
    },
  );
  return taken ? null : linked;
}

/** Where an outage's card leads: its lead chat, else another chat working it, else the War Room. */
export function useIncidentLinks(
  { environmentId, incident }: FleetIncident,
  activeThreadRef?: ScopedThreadRef | null,
) {
  const navigation = useNavigation();
  const openThread = useOpenLinkedThread();
  const servers = useAtomValue(focusEnvironment.servers);
  const chat = incidentPrimaryChat(incident, environmentId, servers);
  const fix = incidentActiveFix(incident);
  const openTask = (taskId: string) =>
    navigation.navigate("TaskGraph", { environmentId, nodeId: taskId, explicit: true });
  const openRoom = () => navigation.navigate("CustomerWatch", { incidentId: incident.id });
  return {
    chat,
    fix,
    childChats: incidentChildChats(incident, environmentId, servers, activeThreadRef),
    openRoom,
    openFactory: () => openTask(incident.id),
    openChat: () => (chat ? openThread(chat) : openRoom()),
    openChildChat: (child: IncidentChildChat) =>
      child.ref ? openThread(child.ref) : openTask(child.taskId),
    openFix: () => {
      if (!fix) return;
      const ref = incidentRowChat(fix, incident, environmentId, servers);
      if (ref) openThread(ref);
      else openTask(fix.taskId);
    },
  };
}
