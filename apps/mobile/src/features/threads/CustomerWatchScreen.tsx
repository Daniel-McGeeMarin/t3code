// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Incident Command copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import { useIsFocused, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { fleetEmergencies, hasFactoryRoom } from "@t3tools/client-runtime/state/factory-board";
import {
  findWatchItem,
  getCachedWatchBoard,
  selectWatchCoverage,
  watchPhases,
  type WatchHealth,
} from "@t3tools/client-runtime/state/war-room";
import type { IncidentPhase } from "@t3tools/contracts/factory";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useAppActive } from "../../lib/appState";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { focusEnvironment } from "../../state/focus";
import { UnifiedIncidentCommand } from "./UnifiedIncidentCommand";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import {
  EmergencyRoom,
  RoomList,
  RoomNote,
  WarRoomCard,
  WarRoomGroupLabel,
  WarRoomRow,
  type RoomRow,
} from "./WarRoom";

type CustomerWatchParams =
  | { readonly incidentId?: string | undefined; readonly incident?: string | undefined }
  | undefined;

type WatchFilter = "open" | IncidentPhase;

const watchFilters: readonly (readonly [WatchFilter, string])[] = [
  ["open", "Open"],
  ["active_fire", "Active Fire"],
  ["on_guard", "On Guard"],
  ["mitigated", "Mitigated"],
  ["closed", "Closed"],
];

function coverageState(coverage: WatchHealth | null, fresh: boolean, loading: boolean) {
  if (!fresh) return loading ? "connecting" : "offline";
  if (!coverage || (!coverage.total && !coverage.degraded.length)) return "unknown";
  if (coverage.total > 0 && coverage.degraded.length >= coverage.total) return "blind";
  return coverage.degraded.length ? "degraded" : "healthy";
}

const coverageLook: Record<
  ReturnType<typeof coverageState>,
  readonly [symbol: AppSymbolName, tint: string, text: string]
> = {
  healthy: ["checkmark.shield", "accent-adaptive-emerald-700-300", "text-foreground"],
  degraded: [
    "exclamationmark.triangle",
    "accent-adaptive-amber-700-300",
    "text-adaptive-amber-700-300",
  ],
  blind: ["eye.slash", "accent-danger-foreground", "text-danger-foreground"],
  unknown: ["eye", "accent-foreground-muted", "text-foreground-muted"],
  connecting: ["clock", "accent-foreground-muted", "text-foreground-muted"],
  offline: ["wifi.slash", "accent-foreground-muted", "text-foreground-muted"],
};

/** How much of the detector fleet is watching. The incidents listed stay current without it. */
function DetectorCoverage({
  coverage,
  fresh,
  loading,
}: {
  coverage: WatchHealth | null;
  fresh: boolean;
  loading: boolean;
}) {
  const state = coverageState(coverage, fresh, loading);
  const [symbol, tint, text] = coverageLook[state];
  const total = coverage?.total ?? 0;
  const healthy = Math.max(0, total - (coverage?.degraded.length ?? 0));
  const blind = coverage?.degraded.map((name) => name.replaceAll("_", " ")).join(", ");
  const label = {
    healthy: `${healthy} of ${total} detectors healthy`,
    degraded: `${healthy} of ${total} detectors healthy`,
    blind: `Monitoring is blind. 0 of ${total} detectors healthy`,
    unknown: "No detector report",
    connecting: "Connecting to the pager",
    offline: "Offline. Showing the last known incidents",
  }[state];
  return (
    <View accessible className="flex-row items-start gap-2">
      <View className="pt-0.5">
        <SymbolView name={symbol} size={14} tintColorClassName={tint} />
      </View>
      <View className="min-w-0 flex-1">
        <Text className={cn("text-[13px] font-t3-medium tabular-nums", text)}>{label}</Text>
        {fresh && blind ? (
          <Text className="text-xs text-foreground-muted">{`Not watching: ${blind}`}</Text>
        ) : null}
      </View>
    </View>
  );
}

function WatchFilters({
  value,
  counts,
  onChange,
}: {
  value: WatchFilter;
  counts: Readonly<Record<WatchFilter, number>>;
  onChange: (value: WatchFilter) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      className="-mx-4"
      contentContainerClassName="gap-2 px-4"
    >
      {watchFilters.map(([id, label]) => (
        <Pressable
          key={id}
          accessibilityRole="button"
          accessibilityLabel={`${label}, ${counts[id]}`}
          accessibilityState={{ selected: value === id }}
          className={cn(
            "min-h-[44px] flex-row items-center gap-1.5 rounded-full border px-3.5 active:opacity-60",
            value === id ? "border-foreground bg-secondary" : "border-border bg-card",
          )}
          onPress={() => onChange(id)}
        >
          <Text
            className={cn(
              "text-[13px] font-t3-medium",
              value === id ? "text-foreground" : "text-foreground-muted",
            )}
          >
            {label}
          </Text>
          <Text
            className={cn(
              "text-[13px] tabular-nums",
              id === "active_fire" && counts[id] > 0
                ? "font-t3-bold text-danger-foreground"
                : "text-foreground-muted",
            )}
          >
            {counts[id]}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

/** The pager's own incidents, for a server without the Factory. One is open in place at a time. */
function PagerRoom({
  incident,
  onSelect,
}: {
  incident: string | undefined;
  onSelect: (generation: string | undefined) => void;
}) {
  const gt = useGT();
  const open = useOpenLinkedThread();
  const visible = useIsFocused();
  const now = new Date(useNowMinuteMs(useAppActive() && visible)).toISOString();
  const { history, active, groups, coverage, freshness, loading, counts } = getCachedWatchBoard(
    useAtomValue(focusEnvironment.servers),
  );
  const fresh = freshness === "live";
  const [picked, setFilter] = useState<WatchFilter>("open");
  const [closedOverride, setClosedOverride] = useState<{
    incident: string | undefined;
    open: boolean;
  }>();
  // A link to a merged duplicate lands on the incident that absorbed it.
  const linked = incident ? findWatchItem(history, incident) : undefined;
  // A linked incident always shows, whatever phase was last picked.
  const filter = linked && picked !== "open" && linked.phase !== picked ? "open" : picked;
  const shown = linked ?? (incident ? undefined : active[0]);
  const closedExpanded =
    closedOverride && closedOverride.incident === incident
      ? closedOverride.open
      : counts.open === 0 || shown?.phase === "closed";
  const phases: readonly IncidentPhase[] = filter === "open" ? watchPhases : [filter];
  const missing = !!incident && !linked;
  const rows: RoomRow[] = [
    {
      key: "coverage",
      type: "note",
      gap: "section",
      node: <DetectorCoverage coverage={coverage} fresh={fresh} loading={loading} />,
    },
    {
      key: "filters",
      type: "filters",
      node: (
        <WatchFilters
          value={filter}
          counts={counts}
          onChange={(next) => {
            setFilter(next);
            if (linked && next !== "open" && linked.phase !== next) onSelect(undefined);
          }}
        />
      ),
    },
    ...(fresh
      ? []
      : [
          {
            key: "stale",
            type: "note",
            node: (
              <RoomNote warning={!loading}>
                {loading
                  ? gt`Loading incidents…`
                  : gt`Connect to a live server to verify incident status.`}
              </RoomNote>
            ),
          },
        ]),
    ...(missing
      ? [
          {
            key: "missing",
            type: "missing",
            node: (
              <View className="gap-2 rounded-2xl border border-border bg-card p-3.5">
                <RoomNote>
                  {fresh && !loading
                    ? "This incident is no longer in the last 24 hours."
                    : "Looking for this incident. It is not on the last known board."}
                </RoomNote>
                <Button label="All incidents" size="compact" onPress={() => onSelect(undefined)} />
              </View>
            ),
          },
        ]
      : []),
    ...(fresh && !missing && (filter === "open" ? counts.open : counts[filter]) === 0
      ? [
          {
            key: "empty",
            type: "note",
            node: (
              <RoomNote>
                {filter !== "open"
                  ? "Nothing in this phase."
                  : coverage && !coverage.degraded.length
                    ? gt`No active incidents`
                    : gt`No active incidents reported. Detector coverage is reduced.`}
              </RoomNote>
            ),
          },
        ]
      : []),
    ...phases.flatMap((phase): RoomRow[] => {
      const items = groups[phase];
      if (!items.length) return [];
      const folds = phase === "closed" && filter === "open";
      const label = <WarRoomGroupLabel phase={phase} count={items.length} />;
      return [
        {
          key: `label:${phase}`,
          type: folds ? "toggle" : "label",
          gap: "section",
          node: folds ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: closedExpanded }}
              className="min-h-[44px] flex-row items-center gap-1.5 active:opacity-70"
              onPress={() => setClosedOverride({ incident, open: !closedExpanded })}
            >
              <SymbolView
                name={closedExpanded ? "chevron.down" : "chevron.right"}
                size={12}
                tintColorClassName="accent-foreground-muted"
              />
              {label}
              <Text className="text-[11px] text-foreground-muted">{gt`Last 24 hours`}</Text>
            </Pressable>
          ) : (
            label
          ),
        },
        ...(folds && !closedExpanded ? [] : items).map((item): RoomRow => {
          const { generation } = item.incident;
          const selected = item === shown;
          return {
            key: `incident:${generation}`,
            type: selected ? "card" : "row",
            node: selected ? (
              <WarRoomCard item={item} now={now} onOpen={open} />
            ) : (
              <View className="rounded-2xl border border-border bg-card p-1">
                <WarRoomRow item={item} now={now} onPress={() => onSelect(generation)} />
              </View>
            ),
          };
        }),
      ];
    }),
  ];
  return (
    <RoomList
      rows={rows}
      revealKey={linked ? `incident:${linked.incident.generation}` : undefined}
    />
  );
}

/** Detector coverage above Incident Command, said only while a detector is blind. */
function BlindDetectors() {
  const coverage = selectWatchCoverage(useAtomValue(focusEnvironment.servers));
  return coverage?.degraded.length ? (
    <View className="pt-4">
      <DetectorCoverage coverage={coverage} fresh loading={false} />
    </View>
  ) : null;
}

const factoryLead: readonly RoomRow[] = [
  { key: "coverage", type: "note", gap: "none", node: <BlindDetectors /> },
];

function FactoryRoom({
  incident,
  onSelect,
}: {
  incident: string | undefined;
  onSelect: (incidentId: string | undefined) => void;
}) {
  // The pager names an incident by its generation, and the Factory by the pager's own id.
  const linked = useAtomValue(focusEnvironment.servers, (servers) =>
    incident ? findWatchItem(getCachedWatchBoard(servers).history, incident)?.incident : undefined,
  );
  return (
    <UnifiedIncidentCommand
      requestedId={incident}
      aliasId={linked?.id}
      aliasTaskId={linked?.nodeId}
      lead={factoryLead}
      onSelect={onSelect}
    />
  );
}

export function CustomerWatchScreen({ route }: StaticScreenProps<CustomerWatchParams>) {
  const incident = route.params?.incidentId ?? route.params?.incident;
  const gt = useGT();
  const navigation = useNavigation();
  const factory = useAtomValue(focusEnvironment.servers, hasFactoryRoom);
  // The HUD keeps listing emergencies while Factory reconnects, so a tap still has to land on one.
  const heldEmergency = useAtomValue(
    focusEnvironment.servers,
    (servers) =>
      !factory &&
      incident !== undefined &&
      fleetEmergencies(servers).some(({ task }) => task.id === incident),
  );
  // The route holds the selection, so a pick replaces a link instead of hiding it.
  const select = (incidentId: string | undefined) =>
    navigation.setParams({ incidentId, incident: undefined });
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={factory ? "Incident Command" : gt`War Room`}
        onBack={() => navigation.goBack()}
      />
      <ScreenContent surface="canvas">
        {factory ? (
          <FactoryRoom incident={incident} onSelect={select} />
        ) : heldEmergency ? (
          <EmergencyRoom focus={incident} />
        ) : (
          <PagerRoom incident={incident} onSelect={select} />
        )}
      </ScreenContent>
    </View>
  );
}
