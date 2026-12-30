// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import {
  factoryOverview,
  type FactorySlice,
  type OverviewTask,
} from "@t3tools/client-runtime/state/factory-overview";
import { landmark, type GraphIndex } from "@t3tools/client-runtime/state/task-graph";
import type { FactoryGraphResponse } from "@t3tools/contracts/factory";
import { useState, type ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../../components/ui/AppText";
import { RefreshControl } from "../../../components/ui/RefreshControl";
import { useNowMinuteMs } from "../../../lib/clock";
import { focusEnvironment } from "../../../state/focus";
import { useEnvironmentQuery } from "../../../state/query";
import { factoryPanel, PanelLink, PanelNote, SectionHead } from "../factoryLook";
import { DailyReport, HealthLine, LiveGraph, LiveWork, NeedsYou, Pulse } from "../FactoryOverview";
import type { ReportWindow } from "../FactoryReport";
import { nodeRun } from "../factoryRun";
import { LineupStrip } from "../TaskGraphTimeline";
import { useTaskChat, type GraphActions } from "../taskGraphActions";
import { factoryStats } from "../taskOwnership";
import { MobileLineupHistoryView, WorkStrip } from "./AstraMobileFactoryHome";
import type { FactoryPage } from "./FactoryPageTabs";

interface HybridProps {
  data: FactoryGraphResponse;
  index: GraphIndex;
  actions: GraphActions;
  page: Exclude<FactoryPage, "tasks" | "reports">;
  windowHours: ReportWindow;
  onWindowHours: (hours: ReportWindow) => void;
  onSlice: (slice: FactorySlice) => void;
  onReport: () => void;
  onIntake: () => void;
  onLineup: () => void;
  refreshing: boolean;
  onRefresh: () => void;
}

function Page({
  refreshing,
  onRefresh,
  children,
}: Pick<HybridProps, "refreshing" | "onRefresh"> & { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      <View className="gap-3 pt-3">{children}</View>
    </ScrollView>
  );
}

function Overview({
  data,
  index,
  actions,
  windowHours,
  onWindowHours,
  onSlice,
  onReport,
  onIntake,
  onLineup,
  refreshing,
  onRefresh,
}: Omit<HybridProps, "page">) {
  const { environmentId } = actions;
  const report = useEnvironmentQuery(
    focusEnvironment.digest({ environmentId, input: { windowHours } }),
  );
  const chat = useTaskChat(actions);
  const nowMs = useNowMinuteMs();
  const model = factoryOverview(index);
  const stats = factoryStats(data, index);
  const stuck = stats.level === "critical";
  const health = <HealthLine stats={stats} index={index} actions={actions} />;
  return (
    <Page
      refreshing={refreshing}
      onRefresh={() => {
        onRefresh();
        report.refresh();
      }}
    >
      <View className="gap-3 px-3">
        <Pulse
          compact
          model={model}
          digest={report.data}
          windowHours={windowHours}
          onSlice={onSlice}
          onReport={onReport}
        />
        {stuck ? health : null}
        <NeedsYou
          entries={model.needs_you}
          actions={actions}
          submit={async (input) => !!(await actions.submit(input))}
          onAll={() => onSlice("needs_you")}
        />
        <DailyReport
          report={report}
          waiting={new Set(model.needs_you.map(({ task }) => task.id))}
          windowHours={windowHours}
          onWindowHours={onWindowHours}
          onReport={onReport}
          actions={actions}
        />
        <LiveWork model={model} index={index} actions={actions} onSlice={onSlice} />
        <LineupStrip
          actions={actions}
          index={index}
          nowMs={nowMs}
          onChat={(task) => void chat(task)}
          onPickTask={onLineup}
        />
        {data.intakeCount > 0 ? (
          <View className={factoryPanel}>
            <View className="-mt-px">
              <PanelLink
                icon="tray.and.arrow.down"
                label="Intake"
                detail={`${data.intakeCount} waiting to be sorted`}
                onPress={onIntake}
              />
            </View>
          </View>
        ) : null}
        {stuck ? null : health}
      </View>
    </Page>
  );
}

function LiveAgents({ index, actions }: Pick<HybridProps, "index" | "actions">) {
  const [chosen, setChosen] = useState<string>();
  const model = factoryOverview(index);
  const live: readonly OverviewTask[] = [...model.running, ...model.shipping];
  const rows = live.flatMap(({ task: node }) => {
    const task = nodeRun(node);
    return task ? [{ node, task }] : [];
  });
  const current = live.find(({ task }) => task.id === chosen) ?? live[0];
  return (
    <View className="gap-2 px-3">
      <SectionHead title="Running & shipping" count={live.length} />
      {current ? (
        <>
          <WorkStrip rows={rows} selected={current.task.id} select={setChosen} />
          <View className={factoryPanel}>
            <Text
              accessibilityRole="header"
              className="px-3.5 pt-3 pb-1.5 text-base leading-[22px] font-t3-bold text-foreground"
            >
              {landmark(current.task)}
            </Text>
            <LiveGraph full key={current.task.id} entry={current} index={index} actions={actions} />
          </View>
        </>
      ) : (
        <View className={factoryPanel}>
          <PanelNote>No agent is running. Queued work starts by itself as slots open.</PanelNote>
        </View>
      )}
    </View>
  );
}

/**
 * The Hybrid design: the Opus vitals, decisions, report and agent graph on the overview, with
 * Astra's own views for live agents and for the lineup and its history.
 */
export function HybridMobileFactory({ page, ...props }: HybridProps) {
  const { index, actions, refreshing, onRefresh } = props;
  if (page === "overview") return <Overview {...props} />;
  return (
    <Page key={page} refreshing={refreshing} onRefresh={onRefresh}>
      {page === "live" ? (
        <LiveAgents index={index} actions={actions} />
      ) : (
        <MobileLineupHistoryView index={index} actions={actions} />
      )}
    </Page>
  );
}
