import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { fleetEmergencies, hasFactoryRoom } from "@t3tools/client-runtime/state/factory-board";
import {
  findWatchItem,
  groupWatchByPhase,
  selectCustomerWatchHistory,
  selectWatchHealth,
  watchPhases,
} from "@t3tools/client-runtime/state/war-room";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useNowMinuteMs } from "../../lib/clock";
import { focusEnvironment } from "../../state/focus";
import { UnifiedIncidentCommand, useIncidentRoom } from "./UnifiedIncidentCommand";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { EmergencyRoom, WarRoomCard, WarRoomGroupLabel, WarRoomHealthPill } from "./WarRoom";

type CustomerWatchParams = { readonly incidentId?: string; readonly incident?: string } | undefined;

export function CustomerWatchScreen({ route }: StaticScreenProps<CustomerWatchParams>) {
  const incident = route.params?.incidentId ?? route.params?.incident;
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const open = useOpenLinkedThread();
  const now = new Date(useNowMinuteMs()).toISOString();
  const servers = useAtomValue(focusEnvironment.servers);
  const all = selectCustomerWatchHistory(servers);
  const linked = incident ? findWatchItem(all, incident) : undefined;
  const groups = groupWatchByPhase(all);
  const health = selectWatchHealth(servers);
  const factory = hasFactoryRoom(servers);
  const requestedId = incident;
  const room = useIncidentRoom(requestedId);
  // The HUD keeps listing emergencies while Factory reconnects, so a tap still has to land on one.
  const heldEmergency =
    !factory &&
    requestedId !== undefined &&
    fleetEmergencies(servers).some(({ task }) => task.id === requestedId);
  const active = all.length - groups.closed.length;
  const [closedOverride, setClosedOverride] = useState<boolean | null>(null);
  // Closed incidents stay out of the way while anything is open.
  const closedExpanded = closedOverride ?? active === 0;
  const fresh = servers.some(
    (s) => s.status === "live" && s.board?.sources.pager.status === "fresh",
  );
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        // oxlint-disable-next-line t3code/no-untranslated-copy -- Fork-specific Incident Command copy stays in English.
        title={factory && room.status === "ready" ? "Incident Command" : gt`War Room`}
        onBack={() => navigation.goBack()}
      />
      <ScreenContent surface="canvas">
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
        >
          <View className="gap-5 p-4">
            {health ? <WarRoomHealthPill health={health} /> : null}
            {factory && room.status === "ready" ? (
              <UnifiedIncidentCommand
                room={room}
                requestedId={requestedId}
                request={route.params}
              />
            ) : factory && room.status === "loading" ? (
              <Text className="text-sm text-foreground-muted">{gt`Loading incidents…`}</Text>
            ) : factory || heldEmergency ? (
              <EmergencyRoom
                focus={linked?.incident.id ?? incident}
                focusTaskId={linked?.incident.nodeId}
              />
            ) : (
              <>
                {!fresh ? (
                  <Text className="text-sm text-foreground-muted">
                    {servers.some((s) => s.status === "loading")
                      ? gt`Loading incidents…`
                      : gt`Connect to a live server to verify incident status.`}
                  </Text>
                ) : null}
                {fresh && active === 0 ? (
                  <Text className="text-sm text-foreground-muted">
                    {health
                      ? gt`No active incidents reported. Detector coverage is reduced.`
                      : gt`No active incidents`}
                  </Text>
                ) : null}
                {watchPhases.map((phase) => {
                  const items = groups[phase];
                  if (!items.length) return null;
                  const closed = phase === "closed";
                  return (
                    <View key={phase} className="gap-2">
                      {closed ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ expanded: closedExpanded }}
                          className="min-h-[44px] flex-row items-center gap-1.5 active:opacity-70"
                          onPress={() => setClosedOverride(!closedExpanded)}
                        >
                          <SymbolView
                            name={closedExpanded ? "chevron.down" : "chevron.right"}
                            size={12}
                            tintColorClassName="accent-foreground-muted"
                          />
                          <WarRoomGroupLabel phase={phase} count={items.length} />
                          <Text className="text-[11px] text-foreground-muted">{gt`Last 24 hours`}</Text>
                        </Pressable>
                      ) : (
                        <WarRoomGroupLabel phase={phase} count={items.length} />
                      )}
                      {closed && !closedExpanded
                        ? null
                        : items.map((item) => (
                            <WarRoomCard
                              key={item.incident.generation + ":" + item.incident.evidenceRev}
                              item={item}
                              now={now}
                              onOpen={open}
                            />
                          ))}
                    </View>
                  );
                })}
              </>
            )}
          </View>
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
