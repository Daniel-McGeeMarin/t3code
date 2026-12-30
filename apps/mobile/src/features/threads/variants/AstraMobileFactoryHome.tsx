// oxlint-disable t3code/no-untranslated-copy -- Factory uses the shared English board vocabulary.
import { turnThread, lineupHistoryStatus } from "@t3tools/client-runtime/state/factory-board";
import { taskStopKey, type FactorySlice } from "@t3tools/client-runtime/state/factory-overview";
import { focusRowKey, focusTime, rosterHasOpenSlot } from "@t3tools/client-runtime/state/focus";
import {
  graphIndex,
  landmark,
  mergeTaskPages,
  teammate,
  type GraphIndex,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryGraphResponse } from "@t3tools/contracts/factory";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { RefreshControl } from "../../../components/ui/RefreshControl";
import { useNowMinuteMs } from "../../../lib/clock";
import { cn } from "../../../lib/cn";
import { focusEnvironment } from "../../../state/focus";
import { useEnvironmentQuery } from "../../../state/query";
import { AstraMobileAgentGraph } from "./AstraMobileAgentGraph";
import { FactoryDecisionCard } from "../FactoryDecisionCard";
import { LineupHistoryList } from "../FactoryHistoryShelves";
import { factoryHistoryTitle, lineupHistoryDestination } from "../factoryHistory";
import { factoryPanel } from "../factoryLook";
import { PullRequestLink, ReopenLineupTurn } from "../FactoryTurns";
import { needsRunDetail, nodeRun, runLabel, type FactoryRun } from "../factoryRun";
import { useTaskChat, type GraphActions } from "../taskGraphActions";
import { LineupStrip } from "../TaskGraphTimeline";
import { taskAutonomy, taskOwner } from "../taskOwnership";
import type { FactoryPage } from "./FactoryPageTabs";
import { AstraDeliveryPipeline } from "./AstraMobileTaskParts";

type Switch = (page: FactoryPage) => void;

interface HomeProps {
  data: FactoryGraphResponse;
  index: GraphIndex;
  actions: GraphActions;
  page: "overview" | "live" | "lineup";
  show: Switch;
  onSlice: (slice: FactorySlice) => void;
  refresh: () => void;
  refreshing: boolean;
}
function Heading({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children?: ReactNode;
}) {
  return (
    <View className="min-h-[44px] flex-row items-center gap-2">
      <Text accessibilityRole="header" className="shrink text-lg font-t3-bold">
        {title}
      </Text>
      {count !== undefined ? (
        <Text className="font-mono text-xs tabular-nums text-foreground-muted">{count}</Text>
      ) : null}
      <View className="flex-1" />
      {children}
    </View>
  );
}
function Link({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className="min-h-[44px] min-w-[44px] flex-row items-center justify-center gap-1 active:opacity-60"
    >
      <Text className="text-[13px] font-t3-medium text-foreground-muted">{label}</Text>
      <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}
export type Work = { node: Task; task: FactoryRun };

/** The tasks with an agent or a release on them, one tap apart. */
export function WorkStrip({
  rows,
  selected,
  select,
}: {
  rows: readonly Work[];
  selected: string;
  select: (id: string) => void;
}) {
  if (rows.length < 2) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerClassName="gap-2 py-1"
    >
      {rows.map(({ node, task }) => (
        <Pressable
          key={node.id}
          accessibilityRole="button"
          accessibilityState={{ selected: node.id === selected }}
          onPress={() => select(node.id)}
          className={cn(
            "min-h-[56px] max-w-[220px] justify-center gap-1 rounded-xl border px-3 py-2 active:opacity-60",
            selected === node.id ? "border-foreground/50 bg-secondary" : "border-border bg-card",
          )}
        >
          <Text numberOfLines={1} className="text-sm font-t3-medium">
            {landmark(node)}
          </Text>
          <Text
            numberOfLines={1}
            className={cn(
              "text-xs tabular-nums",
              task.state === "running"
                ? "text-adaptive-emerald-700-300"
                : task.state === "waiting_human"
                  ? "text-adaptive-amber-700-300"
                  : "text-foreground-muted",
            )}
          >
            {runLabel(task)}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

function WorkPanel({
  rows,
  decision = false,
  home,
}: {
  rows: Work[];
  decision?: boolean;
  home: HomeProps;
}) {
  const { actions, index, data, show, page } = home;
  const { environmentId } = actions;
  const [choice, select] = useState<string>();
  const selected = rows.find((row) => row.node.id === choice) ?? rows[0];
  const needsDetail =
    selected && (selected.node.detailLoaded === false || needsRunDetail(selected.task));
  const query = useEnvironmentQuery(
    selected && needsDetail
      ? focusEnvironment.getTask({
          environmentId,
          input: { environmentId, nodeId: selected.node.id },
        })
      : null,
  );
  if (!selected) return null;
  const detail = query.data?.node.id === selected.node.id ? query.data : null;
  const task = detail ? (nodeRun(detail.node) ?? selected.task) : selected.task;
  const node = detail?.node ?? selected.node;
  const graph = detail ? graphIndex(mergeTaskPages(data, [], detail)) : index;
  const compact = page === "overview";
  const chat = turnThread(task, environmentId);
  return (
    <View className="gap-2">
      <Heading
        title={decision ? "Needs you" : compact ? "Autonomous work" : "Running & shipping"}
        count={rows.length}
      >
        {decision ? (
          <Link label="All decisions" onPress={() => home.onSlice("needs_you")} />
        ) : compact ? (
          <Link label="Live agents" onPress={() => show("live")} />
        ) : null}
      </Heading>
      <WorkStrip rows={rows} selected={node.id} select={select} />
      <Pressable
        accessibilityRole="button"
        onPress={() => actions.pick(node.id)}
        className="min-h-[44px] flex-row items-center gap-2 active:opacity-60"
      >
        <Text
          className={cn(
            "rounded-md px-2 py-1 text-xs font-t3-medium",
            taskAutonomy(node) === "auto"
              ? "bg-adaptive-emerald-700-300/15 text-adaptive-emerald-700-300"
              : "bg-secondary text-foreground",
          )}
        >
          {taskAutonomy(node) === "auto" ? "Auto" : "Human"}
        </Text>
        <Text className="min-w-0 flex-1 text-base font-t3-medium">{landmark(node)}</Text>
        <SymbolView name="chevron.right" size={13} tintColorClassName="accent-foreground-muted" />
      </Pressable>
      {query.error ? (
        <Button tone="text" label="Retry task details" onPress={query.refresh} />
      ) : null}
      {decision ? (
        <FactoryDecisionCard
          key={taskStopKey(task)}
          task={task}
          environmentId={environmentId}
          readOnly={
            actions.readOnly ||
            !!teammate(node, graph) ||
            task.state !== "waiting_human" ||
            (!!needsDetail && !detail)
          }
          busy={actions.disabled}
          submit={async (input) => !!(await actions.submit(input))}
          onOpenChat={chat ? () => actions.open(chat) : undefined}
        />
      ) : (
        <>
          {!compact && task.brief ? (
            <Text className="text-sm leading-5 text-foreground-muted">{task.brief}</Text>
          ) : null}
          <AstraMobileAgentGraph
            key={task.id}
            task={task}
            environmentId={environmentId}
            index={graph}
            onPick={actions.pick}
            onOpen={actions.open}
            preview={compact}
          />
          <PullRequestLink task={task} />
          {task.state === "waiting_release" && !task.waitOnTasks?.length ? (
            <AstraDeliveryPipeline task={task} />
          ) : null}
          {!compact && task.acceptance ? (
            <View className="gap-1 border-t border-border pt-3">
              <Text className="text-sm font-t3-bold">Acceptance criteria</Text>
              <Text className="text-sm leading-5 text-foreground-muted">{task.acceptance}</Text>
            </View>
          ) : null}
        </>
      )}
    </View>
  );
}

function DailyReport({ actions, show }: { actions: GraphActions; show: Switch }) {
  const { environmentId } = actions;
  const query = useEnvironmentQuery(
    focusEnvironment.digest({ environmentId, input: { windowHours: 24 } }),
  );
  const report = query.data;
  const flow = report?.flowEfficiency;
  const items = [...(report?.shipped ?? []), ...(report?.completedOps ?? [])]
    .sort((a, b) => b.doneAt.localeCompare(a.doneAt))
    .slice(0, 3);
  const segments = flow
    ? ([
        ["Active", flow.activePct, "bg-adaptive-emerald-700-300"],
        [
          "Human wait",
          flow.necessaryHumanWaitPct + flow.avoidableHumanWaitPct,
          "bg-adaptive-amber-700-300",
        ],
        ["Other", flow.otherWaitPct, "bg-foreground-muted/40"],
      ] as const)
    : [];
  return (
    <View className="gap-2">
      <Heading title="Daily report">
        <Link label="Last 24 hours" onPress={() => show("reports")} />
      </Heading>
      {query.error ? <Button label="Retry daily report" onPress={query.refresh} /> : null}
      {report && flow ? (
        <View className="overflow-hidden rounded-2xl border border-border bg-card">
          <View className="gap-3 p-3">
            <View className="flex-row flex-wrap items-center gap-2">
              <Text className="flex-1 text-sm font-t3-bold">Flow pulse</Text>
              <Text className="text-[13px] font-t3-medium tabular-nums">
                {report.shipped.length} shipped · {report.completedOps.length} ops completed
              </Text>
            </View>
            {flow.totalTrackedSeconds ? (
              <>
                <View className="h-1.5 flex-row gap-0.5 overflow-hidden rounded-full bg-secondary">
                  {segments.map(([label, value, color]) =>
                    value > 0 ? (
                      <View key={label} style={{ flex: value }} className={color} />
                    ) : null,
                  )}
                </View>
                <View className="flex-row flex-wrap justify-between gap-2">
                  {segments.map(([label, value, color]) => (
                    <View key={label} className="flex-row items-center gap-1">
                      <View className={cn("size-1.5 rounded-full", color)} />
                      <Text className="text-xs text-foreground-muted">{label}</Text>
                      <Text className="font-mono text-xs tabular-nums">{Math.round(value)}%</Text>
                    </View>
                  ))}
                </View>
              </>
            ) : (
              <Text className="text-xs text-foreground-muted">No time tracked yet.</Text>
            )}
          </View>
          {items.map((item) => (
            <View
              key={item.taskId}
              className="flex-row items-center gap-2 border-t border-border px-3 py-1"
            >
              <Pressable
                accessibilityRole="button"
                className="min-h-[48px] min-w-0 flex-1 justify-center gap-0.5 active:opacity-60"
                onPress={() =>
                  item.threadId
                    ? actions.open({ environmentId, threadId: item.threadId })
                    : actions.pick(item.taskId)
                }
              >
                <Text numberOfLines={2} className="text-sm font-t3-medium">
                  {item.title}
                </Text>
                <Text numberOfLines={1} className="text-xs tabular-nums text-foreground-muted">
                  {[item.repo, focusTime(item.doneAt)].filter(Boolean).join(" · ")}
                </Text>
              </Pressable>
              {"prUrl" in item ? <PullRequestLink task={item} /> : null}
            </View>
          ))}
          {!items.length ? (
            <Text className="px-3 pb-3 text-sm text-foreground-muted">No finished work yet.</Text>
          ) : null}
        </View>
      ) : !query.error ? (
        <Text className="text-sm text-foreground-muted">Loading receipts…</Text>
      ) : null}
    </View>
  );
}

function Lineup({ index, actions }: Pick<HomeProps, "index" | "actions">) {
  const chat = useTaskChat(actions);
  const nowMs = useNowMinuteMs();
  return (
    <LineupStrip
      startsOpen
      actions={actions}
      index={index}
      nowMs={nowMs}
      onChat={(task) => void chat(task)}
    />
  );
}

function NextInLineup({ actions }: Pick<HomeProps, "actions">) {
  const { lineup, environmentId } = actions;
  const [more, setMore] = useState(false);
  const queue = lineup.queue.filter(
    (item) => item.kind === "thread" || item.environmentId === environmentId,
  );
  if (!queue.length) return null;
  return (
    <View>
      <Heading title="Next in lineup" count={queue.length} />
      <Text className="pb-2 text-xs text-foreground-muted">
        Pinned first, then ranked automatically. Adding a task keeps its owner.
      </Text>
      <View className={factoryPanel}>
        {(more ? queue : queue.slice(0, 4)).map((item, at) => {
          const title = item.kind === "thread" ? item.thread.title : landmark(item);
          return (
            <View
              key={focusRowKey(item)}
              className={cn(
                "flex-row items-center gap-2 py-1 pr-2 pl-3.5",
                at > 0 && "border-t border-border",
              )}
            >
              <Pressable
                accessibilityRole="button"
                className="min-h-[44px] min-w-0 flex-1 justify-center active:opacity-60"
                onPress={() =>
                  item.kind === "task"
                    ? actions.pick(item.nodeId)
                    : actions.open({
                        environmentId: item.thread.environmentId,
                        threadId: item.thread.id,
                      })
                }
              >
                <Text numberOfLines={2} className="text-sm font-t3-medium">
                  {title}
                </Text>
              </Pressable>
              {!actions.readOnly && !(item.kind === "task" && item.parked) ? (
                <Button
                  size="compact"
                  label="+ Lineup"
                  accessibilityLabel={`Add ${title} to lineup`}
                  disabled={!rosterHasOpenSlot(lineup.roster)}
                  onPress={() => lineup.add(item.rosterKey)}
                />
              ) : null}
            </View>
          );
        })}
      </View>
      {queue.length > 4 ? (
        <Link
          label={more ? "Show fewer" : `Show ${queue.length - 4} more`}
          onPress={() => setMore(!more)}
        />
      ) : null}
    </View>
  );
}

const historyOf = ({ lineup, environmentId }: GraphActions) =>
  lineup.history.filter((item) => item.factoryEnvironmentId === environmentId);

/** The lineup, what would take its next slot, and everything that has left it, with the way back in. */
export function MobileLineupHistoryView({ index, actions }: Pick<HomeProps, "index" | "actions">) {
  const { lineup, environmentId } = actions;
  const rows = historyOf(actions);
  return (
    <View className="gap-3 px-3">
      <Lineup index={index} actions={actions} />
      <NextInLineup actions={actions} />
      <View>
        <Heading title="Lineup history" count={rows.length} />
        <View className={cn(factoryPanel, "py-1")}>
          <LineupHistoryList
            spelledOut
            pane="sidebar"
            rows={rows}
            fallbackEnvironmentId={environmentId}
            onOpenThread={(ref) =>
              actions.open({
                environmentId: EnvironmentId.make(ref.environmentId),
                threadId: ThreadId.make(ref.threadId),
              })
            }
            onOpenTask={actions.pick}
            canOperate={() => !actions.readOnly}
            onReadd={(item) =>
              lineup.readd(item.nodeId, {
                revision: item.revision,
                state: item.state,
                environmentId: item.factoryEnvironmentId,
              })
            }
            renderReopen={(item) =>
              actions.readOnly ? null : (
                <ReopenLineupTurn
                  compact
                  task={{ id: item.nodeId, title: item.title }}
                  environmentId={environmentId}
                  busy={actions.disabled}
                  submit={async (input) => {
                    if (!(await actions.submit(input))) return false;
                    actions.pick(item.nodeId);
                    return true;
                  }}
                />
              )
            }
          />
        </View>
      </View>
    </View>
  );
}

/** The overview's share of the lineup: the slots and the latest two that left them. */
function LineupSummary({ index, actions, show }: Pick<HomeProps, "index" | "actions" | "show">) {
  const { environmentId } = actions;
  const rows = historyOf(actions);
  return (
    <View className="gap-3 px-4">
      <Heading title="Lineup & history">
        <Link label="View all" onPress={() => show("lineup")} />
      </Heading>
      <Lineup index={index} actions={actions} />
      <View>
        <Heading title="Lineup history" count={rows.length} />
        {rows.slice(0, 2).map((item) => (
          <Pressable
            key={item.nodeId}
            accessibilityRole="button"
            className="min-h-[52px] justify-center gap-1 border-t border-border py-2 active:opacity-60"
            onPress={() => {
              const destination = lineupHistoryDestination(item, environmentId);
              if (destination.kind === "thread") actions.open(destination);
              else actions.pick(item.nodeId);
            }}
          >
            <Text numberOfLines={1} className="text-sm font-t3-medium">
              {factoryHistoryTitle(item)}
            </Text>
            <Text className="text-xs tabular-nums text-foreground-muted">
              {lineupHistoryStatus(item).label} · {focusTime(item.lastActivityAt, true)}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** The Astra design: decisions and the report first, with a page each for agents and the lineup. */
export function AstraMobileFactoryHome(props: HomeProps) {
  const insets = useSafeAreaInsets();
  const { data, actions, index, page, show } = props;
  const work: Work[] = [];
  const decisions: Work[] = [];
  let human = 0;
  for (const node of data.nodes) {
    if (teammate(node, index)) continue;
    const task = nodeRun(node);
    if (!task || task.state === "done" || task.state === "trashed" || task.state === "parked")
      continue;
    const owner = taskOwner(node);
    if (owner === "escalated") decisions.push({ node, task });
    else if (owner === "you") human++;
    else if (
      task.state === "running" ||
      (task.state === "waiting_release" && !task.waitOnTasks?.length)
    )
      work.push({ node, task });
  }
  decisions.sort(
    (a, b) =>
      Number(b.task.pauseKind === "mess_report") - Number(a.task.pauseKind === "mess_report") ||
      a.node.effectivePriority.localeCompare(b.node.effectivePriority),
  );
  work.sort((a, b) => Number(b.task.state === "running") - Number(a.task.state === "running"));
  return (
    <ScrollView
      key={page}
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      refreshControl={<RefreshControl refreshing={props.refreshing} onRefresh={props.refresh} />}
    >
      <View className="gap-5 pt-3">
        {page !== "lineup" ? (
          <View className="gap-5 px-4">
            {page === "overview" ? (
              <>
                {decisions.length ? (
                  <WorkPanel home={props} rows={decisions} decision />
                ) : (
                  <View className="flex-row items-center gap-2 py-1">
                    <SymbolView
                      name="checkmark.circle"
                      size={16}
                      tintColorClassName="accent-adaptive-emerald-700-300"
                    />
                    <Text className="text-sm text-foreground-muted">No decisions waiting</Text>
                  </View>
                )}
                <DailyReport actions={actions} show={show} />
              </>
            ) : null}
            {work.length ? (
              <WorkPanel home={props} rows={work} />
            ) : (
              <View>
                <Heading title="Autonomous work" />
                <Text className="text-sm text-foreground-muted">
                  No agents running or shipping.
                </Text>
              </View>
            )}
            <View className="flex-row flex-wrap justify-between gap-2 border-y border-border">
              <Link label={`Owned by you · ${human}`} onPress={() => props.onSlice("owned")} />
              <Link label="Autonomous queue" onPress={() => props.onSlice("queued")} />
            </View>
          </View>
        ) : null}
        {page === "overview" ? (
          <LineupSummary index={index} actions={actions} show={show} />
        ) : page === "lineup" ? (
          <MobileLineupHistoryView index={index} actions={actions} />
        ) : null}
      </View>
    </ScrollView>
  );
}
