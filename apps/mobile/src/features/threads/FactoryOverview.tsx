// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { taskGraphThread, taskNeighbors } from "@t3tools/client-runtime/state/factory-agent-graph";
import {
  isReleasePaused,
  taskProgress,
  taskTurnLabel,
  waitLabel,
} from "@t3tools/client-runtime/state/factory-board";
import {
  factoryOverview,
  overviewReport,
  taskStopKey,
  type FactoryOverviewModel,
  type FactorySlice,
  type OverviewTask,
} from "@t3tools/client-runtime/state/factory-overview";
import { focusPriority, taskPriorityTag } from "@t3tools/client-runtime/state/focus";
import {
  landmark,
  needsTaskDetail,
  phaseLabel,
  type GraphIndex,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryDigest, FactoryGraphResponse } from "@t3tools/contracts/factory";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";
import { TaskAgentGraph } from "./FactoryAgentGraph";
import { FactoryDecisionCard } from "./FactoryDecisionCard";
import { LineupHistoryList } from "./FactoryHistoryShelves";
import {
  factoryPanel,
  PanelLink,
  PanelNote,
  PillButton,
  SectionHead,
  ToneDot,
  toneText,
  type FactoryTone,
} from "./factoryLook";
import {
  counted,
  FlowPulse,
  MessRow,
  ReceiptRow,
  reportWindow,
  ReportWindowControl,
  type ReportWindow,
} from "./FactoryReport";
import { nodeRun } from "./factoryRun";
import { DeliveryRail } from "./FactoryTaskParts";
import { FactoryHealthRow, FactoryHealthSheet } from "./TaskGraphOwnership";
import { LineupStrip } from "./TaskGraphTimeline";
import { TaskPriorityPill } from "./TaskPriorityPill";
import { factoryStats, type FactoryStats } from "./taskOwnership";
import { useTaskChat, type GraphActions } from "./taskGraphActions";

const RECEIPTS = 5;
const DECISIONS = 5;
const LIVE = 6;
const OWNED = 5;
const HISTORY = 5;

/** One number, what it means right now, and a tap to the tasks behind it. */
function PulseCell({
  label,
  value,
  detail,
  tone = "neutral",
  compact,
  onPress,
}: {
  label: string;
  value: number | null;
  detail: string;
  tone?: FactoryTone;
  compact: boolean;
  onPress: () => void;
}) {
  const quiet = !value;
  const name = (
    <Text
      numberOfLines={1}
      className={cn("text-xs text-foreground-muted", compact && "min-w-0 flex-1")}
    >
      {label}
    </Text>
  );
  const number = (
    <Text
      className={cn(
        "font-t3-bold tabular-nums",
        compact ? "text-base leading-5" : "text-2xl leading-8",
        quiet ? "text-foreground-muted" : tone === "neutral" ? "text-foreground" : toneText[tone],
      )}
    >
      {value ?? "–"}
    </Text>
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value ?? "not loaded"}, ${detail}`}
      className={cn(
        "min-w-0 flex-1 justify-center gap-0.5 active:bg-secondary",
        compact ? "min-h-[52px] px-2.5 py-1.5" : "min-h-[84px] px-3 py-2.5",
      )}
      onPress={onPress}
    >
      {compact ? (
        <View className="flex-row items-baseline gap-1">
          {name}
          {number}
        </View>
      ) : (
        <>
          {name}
          {number}
        </>
      )}
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.85}
        className={cn(
          "text-xs leading-4",
          tone === "neutral" || quiet ? "text-foreground-muted" : toneText[tone],
        )}
      >
        {detail}
      </Text>
    </Pressable>
  );
}

export function Pulse({
  compact = false,
  model,
  digest,
  windowHours,
  onSlice,
  onReport,
}: {
  /** Half the height, for a screen with more to show under it. */
  compact?: boolean;
  model: FactoryOverviewModel;
  digest: FactoryDigest | null;
  windowHours: ReportWindow;
  onSlice: (slice: FactorySlice) => void;
  onReport: () => void;
}) {
  const messes = model.needs_you.filter(({ task }) => task.pauseKind === "mess_report").length;
  const paused = model.shipping.filter(({ task }) => isReleasePaused(task)).length;
  const { label } = reportWindow(windowHours);
  return (
    <View accessibilityLabel="Factory pulse" className={factoryPanel}>
      <View className="flex-row">
        <PulseCell
          compact={compact}
          label="Needs you"
          value={model.needs_you.length}
          tone={messes ? "critical" : "attention"}
          detail={
            messes
              ? counted(messes, "mess report")
              : model.needs_you.length
                ? "Waiting on you"
                : "All clear"
          }
          onPress={() => onSlice("needs_you")}
        />
        <View className="w-px bg-border" />
        <PulseCell
          compact={compact}
          label="Owned by you"
          value={model.owned.length}
          detail="You move these"
          onPress={() => onSlice("owned")}
        />
        <View className="w-px bg-border" />
        <PulseCell
          compact={compact}
          label="Running"
          value={model.running.length}
          tone="live"
          detail="Without you"
          onPress={() => onSlice("running")}
        />
      </View>
      <View className="h-px bg-border" />
      <View className="flex-row">
        <PulseCell
          compact={compact}
          label="Shipping"
          value={model.shipping.length}
          tone={paused ? "attention" : "neutral"}
          detail={paused ? `${paused} paused` : "Review to live"}
          onPress={() => onSlice("shipping")}
        />
        <View className="w-px bg-border" />
        <PulseCell
          compact={compact}
          label="Queued"
          value={model.queued.length}
          detail={model.waiting ? `${model.waiting} waiting` : "Next in line"}
          onPress={() => onSlice("queued")}
        />
        <View className="w-px bg-border" />
        <PulseCell
          compact={compact}
          label={`Shipped ${label}`}
          value={digest ? digest.shipped.length : null}
          tone="live"
          detail="See receipts"
          onPress={onReport}
        />
      </View>
    </View>
  );
}

/** Every stop that waits for a person. One is open at a time, so the screen never becomes a form. */
export function NeedsYou({
  entries,
  actions,
  submit,
  onAll,
}: {
  entries: readonly OverviewTask[];
  actions: GraphActions;
  submit: Parameters<typeof FactoryDecisionCard>[0]["submit"];
  onAll: () => void;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [sent, setSent] = useState<{ id: string; title: string; answer: string } | null>(null);
  // While the card is still here it says so itself.
  const confirmed = sent && !entries.some(({ task }) => task.id === sent.id) ? sent : null;
  const shown = entries.slice(0, DECISIONS);
  const open = shown.some(({ task }) => task.id === chosen) ? chosen : shown[0]?.task.id;
  if (!shown.length && !confirmed) return null;
  return (
    <View className="gap-2">
      <SectionHead
        title="Needs you"
        count={entries.length}
        action={entries.length > shown.length ? { label: "See all", onPress: onAll } : undefined}
      />
      {confirmed ? (
        <View className={cn(factoryPanel, "flex-row items-center gap-2 pl-3.5")}>
          <SymbolView
            name="checkmark"
            size={14}
            tintColorClassName="accent-adaptive-emerald-700-300"
          />
          <Pressable
            accessibilityRole="button"
            accessibilityHint="Opens the task"
            className="min-h-[44px] min-w-0 flex-1 justify-center py-1.5 active:opacity-60"
            onPress={() => actions.pick(confirmed.id)}
          >
            <Text
              numberOfLines={2}
              accessibilityLiveRegion="polite"
              className="text-[13px] leading-[18px] text-foreground-muted"
            >
              Sent: <Text className="font-t3-medium text-foreground">{confirmed.answer}</Text>
              {` to ${confirmed.title}`}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dismiss"
            className="size-[44px] items-center justify-center active:opacity-60"
            onPress={() => setSent(null)}
          >
            <SymbolView name="xmark" size={12} tintColorClassName="accent-foreground-muted" />
          </Pressable>
        </View>
      ) : null}
      {shown.map(({ task, owner }) => {
        const title = landmark(task);
        if (task.id !== open) {
          const mess = task.pauseKind === "mess_report";
          return (
            <Pressable
              key={task.id}
              accessibilityRole="button"
              accessibilityState={{ expanded: false }}
              className={cn(
                factoryPanel,
                "min-h-[48px] flex-row items-center gap-2.5 px-3.5 py-2 active:bg-secondary",
              )}
              onPress={() => setChosen(task.id)}
            >
              <ToneDot tone={mess ? "critical" : "attention"} />
              <Text
                numberOfLines={1}
                className="min-w-0 flex-1 text-sm font-t3-medium text-foreground"
              >
                {title}
              </Text>
              {mess ? (
                <Text className={cn("shrink-0 text-xs", toneText.critical)}>Mess report</Text>
              ) : null}
              <SymbolView
                name="chevron.down"
                size={12}
                tintColorClassName="accent-foreground-muted"
              />
            </Pressable>
          );
        }
        const run = nodeRun(task);
        const chat = owner ? null : taskGraphThread(task, actions.environmentId);
        // A raised hand from outside the Factory has no answer to send. Its chat takes it.
        if (!run || run.state !== "waiting_human")
          return (
            <View
              key={task.id}
              className="gap-2.5 rounded-2xl border border-adaptive-amber-700-300/45 bg-card p-3.5"
            >
              <Text className={cn("text-[13px] font-t3-bold", toneText.attention)}>Needs you</Text>
              <Text className="text-base leading-[22px] font-t3-bold text-foreground">{title}</Text>
              <Text className="text-sm leading-5 text-foreground-muted">
                {task.humanQuestion?.trim() || "The agent is waiting for you in its chat."}
              </Text>
              <View className="flex-row gap-2">
                {chat ? (
                  <Button
                    size="compact"
                    tone="primary"
                    icon="bubble.left"
                    label="Open chat"
                    onPress={() => actions.open(chat)}
                  />
                ) : null}
                <Button
                  size="compact"
                  label="Details"
                  accessibilityLabel={`Open task: ${title}`}
                  onPress={() => actions.pick(task.id)}
                />
              </View>
            </View>
          );
        return (
          <FactoryDecisionCard
            key={taskStopKey(run)}
            task={run}
            environmentId={actions.environmentId}
            readOnly={actions.readOnly || !!owner}
            busy={actions.disabled}
            submit={submit}
            title={title}
            onOpenTask={() => actions.pick(task.id)}
            onOpenChat={chat ? () => actions.open(chat) : undefined}
            onSent={(answer) => setSent({ id: task.id, title, answer })}
          />
        );
      })}
    </View>
  );
}

export function DailyReport({
  report,
  waiting,
  windowHours,
  onWindowHours,
  onReport,
  actions,
}: {
  report: {
    readonly data: FactoryDigest | null;
    readonly error: string | null;
    readonly isPending: boolean;
    readonly refresh: () => void;
  };
  /** Tasks that already ask for an answer on this screen. */
  waiting: ReadonlySet<string>;
  windowHours: ReportWindow;
  onWindowHours: (hours: ReportWindow) => void;
  onReport: () => void;
  actions: GraphActions;
}) {
  const { data: digest, error, isPending, refresh } = report;
  const summary = digest ? overviewReport(digest, waiting, RECEIPTS) : null;
  const links = {
    now: digest ? Date.parse(digest.generatedAt) : undefined,
    openChat: (threadId: Parameters<Parameters<typeof ReceiptRow>[0]["openChat"]>[0]) =>
      actions.open({ environmentId: actions.environmentId, threadId }),
  };
  return (
    <View className="gap-1">
      <View className="min-h-[44px] flex-row items-center gap-2 pl-1">
        <Text accessibilityRole="header" className="text-[15px] font-t3-bold text-foreground">
          Daily report
        </Text>
        <ReportWindowControl compact value={windowHours} onChange={onWindowHours} />
      </View>
      <View className={factoryPanel}>
        {digest && summary ? (
          <>
            <View className="p-3.5">
              <FlowPulse compact flow={digest.flowEfficiency} />
            </View>
            {summary.messes.map((mess) => (
              <View
                key={[mess.kind, mess.taskId, mess.title, mess.occurredAt].join("\0")}
                className="border-t border-border"
              >
                <MessRow mess={mess} {...links} />
              </View>
            ))}
            {summary.receipts.map((item) => (
              <View key={item.taskId} className="border-t border-border">
                <ReceiptRow item={item} {...links} />
              </View>
            ))}
            {summary.receipts.length ? null : (
              <View className="border-t border-border">
                <PanelNote>
                  {`Nothing finished in the last ${reportWindow(windowHours).spoken}.`}
                </PanelNote>
              </View>
            )}
            <PanelLink
              label="Full report"
              detail={summary.more > 0 ? `${summary.more} more finished` : undefined}
              onPress={onReport}
            />
          </>
        ) : error ? (
          <View className="flex-row items-center gap-2 py-1.5 pr-1.5 pl-3.5">
            <Text className="min-w-0 flex-1 text-[13px] leading-[18px] text-foreground-muted">
              {error}
            </Text>
            <Button size="compact" label="Retry" loading={isPending} onPress={refresh} />
          </View>
        ) : (
          <View accessibilityLabel="Loading the report" className="gap-3 p-3.5">
            <View className="h-2 rounded-full bg-secondary" />
            <View className="h-3 w-4/5 rounded bg-secondary" />
            <View className="h-3 w-3/5 rounded bg-secondary" />
            <View className="h-3 w-2/3 rounded bg-secondary" />
          </View>
        )}
      </View>
    </View>
  );
}

const liveTone = (task: Task): FactoryTone =>
  isReleasePaused(task) ? "attention" : task.state === "sleeping" ? "neutral" : "live";

/** The open row's agents, with the ways into the task and its chat. */
export function LiveGraph({
  entry,
  index,
  actions,
  full: whole = false,
}: {
  /** On a view of its own the task also shows its release steps and what counts as done. */
  full?: boolean;
  entry: OverviewTask;
  index: GraphIndex;
  actions: GraphActions;
}) {
  const { environmentId } = actions;
  const { task: listed, blockers, owner } = entry;
  const detail = useEnvironmentQuery(
    needsTaskDetail(listed)
      ? focusEnvironment.getTask({ environmentId, input: { environmentId, nodeId: listed.id } })
      : null,
  );
  const full = detail.data?.node;
  const task = full?.turns?.length ? { ...listed, turns: full.turns } : listed;
  const run = nodeRun(task);
  if (!run) return null;
  const links = taskNeighbors(task, (id) => index.tasks.get(id), blockers);
  const chat = owner ? null : taskGraphThread(run, environmentId);
  const title = landmark(task);
  const acceptance = (full ?? listed).acceptance?.trim();
  return (
    <View className="gap-1 px-3 pb-2">
      <TaskAgentGraph
        task={run}
        environmentId={environmentId}
        upstream={links.upstream}
        downstream={links.downstream}
        onOpenChat={actions.open}
        onPickTask={actions.pick}
      />
      <View className="flex-row gap-2 pl-[22px]">
        {chat ? (
          <PillButton
            label="Open chat"
            accessibilityLabel={`Open chat for ${title}`}
            icon="bubble.left"
            onPress={() => actions.open(chat)}
          />
        ) : null}
        <PillButton
          label="Details"
          accessibilityLabel={`Open task: ${title}`}
          icon="info.circle"
          onPress={() => actions.pick(task.id)}
        />
      </View>
      {whole && task.state === "waiting_release" && !task.waitOnTasks?.length ? (
        <View className="pt-2">
          <DeliveryRail task={run} />
        </View>
      ) : null}
      {whole && acceptance ? (
        <View className="gap-1 px-1 pt-3 pb-1">
          <Text className="text-sm font-t3-bold text-foreground">Acceptance criteria</Text>
          <Text selectable className="text-sm leading-5 text-foreground-muted">
            {acceptance}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

export function LiveWork({
  model,
  index,
  actions,
  onSlice,
}: {
  model: FactoryOverviewModel;
  index: GraphIndex;
  actions: GraphActions;
  onSlice: (slice: FactorySlice) => void;
}) {
  // Undefined until a person picks. Null once they closed the open one.
  const [chosen, setChosen] = useState<string | null>();
  const live = [...model.running, ...model.shipping];
  const shown = live.slice(0, LIVE);
  const open =
    chosen === null
      ? null
      : shown.some(({ task }) => task.id === chosen)
        ? chosen
        : shown[0]?.task.id;
  const ready = model.queued.length - model.waiting;
  const queue = [
    `${ready} ready`,
    ...(model.waiting ? [`${model.waiting} waiting on others`] : []),
    ...(model.parked ? [`${model.parked} parked`] : []),
  ].join(", ");
  const hidden = live.length - shown.length;
  return (
    <View>
      <SectionHead title="Running without you" count={live.length} />
      <View className={factoryPanel}>
        {shown.map((entry, at) => {
          const { task } = entry;
          const expanded = task.id === open;
          const paused = isReleasePaused(task);
          return (
            <View key={task.id} className={at ? "border-t border-border" : undefined}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                className="min-h-[52px] flex-row items-center gap-2.5 px-3.5 py-2 active:bg-secondary"
                onPress={() => setChosen(expanded ? null : task.id)}
              >
                <ToneDot tone={liveTone(task)} />
                <View className="min-w-0 flex-1">
                  <Text
                    numberOfLines={expanded ? 2 : 1}
                    className="text-sm leading-5 font-t3-medium text-foreground"
                  >
                    {landmark(task)}
                  </Text>
                  <Text
                    numberOfLines={1}
                    className={cn(
                      "text-xs leading-4 tabular-nums",
                      paused ? toneText.attention : "text-foreground-muted",
                    )}
                  >
                    {task.state === "waiting_release"
                      ? waitLabel(task)
                      : task.state === "sleeping"
                        ? "Sleeping"
                        : (taskTurnLabel(task) ?? phaseLabel(entry.phase))}
                    {task.project ? ` · ${task.project}` : ""}
                  </Text>
                </View>
                <SymbolView
                  name={expanded ? "chevron.up" : "chevron.down"}
                  size={12}
                  tintColorClassName="accent-foreground-muted"
                />
              </Pressable>
              {expanded ? <LiveGraph entry={entry} index={index} actions={actions} /> : null}
            </View>
          );
        })}
        {live.length ? null : (
          <PanelNote>No agent is running. Queued work starts by itself as slots open.</PanelNote>
        )}
        {hidden > 0 ? (
          <PanelLink
            label={`${hidden} more running or shipping`}
            onPress={() => onSlice(model.running.length > LIVE ? "running" : "shipping")}
          />
        ) : null}
        <PanelLink label="Queue" detail={queue} onPress={() => onSlice("queued")} />
      </View>
    </View>
  );
}

function OwnedByYou({
  entries,
  actions,
  onAll,
}: {
  entries: readonly OverviewTask[];
  actions: GraphActions;
  onAll: () => void;
}) {
  const shown = entries.slice(0, OWNED);
  return (
    <View>
      <SectionHead
        title="Owned by you"
        count={entries.length}
        action={entries.length > shown.length ? { label: "See all", onPress: onAll } : undefined}
      />
      <View className={factoryPanel}>
        {shown.map(({ task, blockers }, at) => (
          <Pressable
            key={task.id}
            accessibilityRole="button"
            className={cn(
              "min-h-[52px] flex-row items-center gap-2.5 px-3.5 py-2 active:bg-secondary",
              at > 0 && "border-t border-border",
            )}
            onPress={() => actions.pick(task.id)}
          >
            <TaskPriorityPill
              tag={taskPriorityTag(focusPriority(task.effectivePriority), task.kind === "errand")}
            />
            <View className="min-w-0 flex-1">
              <Text numberOfLines={1} className="text-sm leading-5 font-t3-medium text-foreground">
                {landmark(task)}
              </Text>
              <Text numberOfLines={1} className="text-xs leading-4 text-foreground-muted">
                {task.state || blockers.length
                  ? taskProgress(task, blockers.length).headline
                  : task.threadId
                    ? "Has a chat"
                    : "Not started yet"}
              </Text>
            </View>
            <SymbolView
              name="chevron.right"
              size={12}
              tintColorClassName="accent-foreground-muted"
            />
          </Pressable>
        ))}
        {shown.length ? null : <PanelNote>You hold no Factory tasks.</PanelNote>}
      </View>
    </View>
  );
}

function LineupHistory({ actions }: { actions: GraphActions }) {
  const [all, setAll] = useState(false);
  const { history, readd } = actions.lineup;
  return (
    <View>
      <SectionHead
        title="Lineup history"
        count={history.length}
        action={
          history.length > HISTORY
            ? { label: all ? "Show fewer" : "Show all", onPress: () => setAll(!all) }
            : undefined
        }
      />
      <View className={cn(factoryPanel, "py-1")}>
        <LineupHistoryList
          rows={history}
          fallbackEnvironmentId={actions.environmentId}
          pane="sidebar"
          limit={all ? undefined : HISTORY}
          onOpenThread={(ref) =>
            actions.open({
              environmentId: EnvironmentId.make(ref.environmentId),
              threadId: ThreadId.make(ref.threadId),
            })
          }
          onOpenTask={actions.pick}
          canOperate={() => !actions.readOnly}
          onReadd={(row) =>
            readd(row.nodeId, {
              state: row.state,
              environmentId: row.factoryEnvironmentId,
              revision: row.revision,
            })
          }
        />
      </View>
    </View>
  );
}

/** The Factory's own health and the sheet behind it. Without its report the pulse says all there is. */
export function HealthLine({
  stats,
  index,
  actions,
}: {
  stats: FactoryStats;
  index: GraphIndex;
  actions: GraphActions;
}) {
  const [open, setOpen] = useState(false);
  if (stats.source !== "factory") return null;
  return (
    <>
      <FactoryHealthRow stats={stats} onPress={() => setOpen(true)} />
      {open ? (
        <FactoryHealthSheet
          stats={stats}
          index={index}
          onClose={() => setOpen(false)}
          onPick={(id) => {
            setOpen(false);
            actions.pick(id);
          }}
        />
      ) : null}
    </>
  );
}

/**
 * The Opus design, and the sections the Hybrid builds on. The Factory on one screen: what
 * waits on a person, what finished, and who is working. Every number and row leads to the
 * tasks behind it.
 */
export function FactoryOverview({
  data,
  index,
  actions,
  windowHours,
  onWindowHours,
  onSlice,
  onReport,
  onIntake,
  refreshing,
  onRefresh,
}: {
  data: FactoryGraphResponse;
  index: GraphIndex;
  actions: GraphActions;
  windowHours: ReportWindow;
  onWindowHours: (hours: ReportWindow) => void;
  onSlice: (slice: FactorySlice) => void;
  onReport: () => void;
  onIntake: () => void;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { environmentId } = actions;
  const report = useEnvironmentQuery(
    focusEnvironment.digest({ environmentId, input: { windowHours } }),
  );
  const chat = useTaskChat(actions);
  const nowMs = useNowMinuteMs();
  const model = factoryOverview(index);
  const stats = factoryStats(data, index);
  const stuck = stats.level === "critical";
  return (
    <ScrollView
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            onRefresh();
            report.refresh();
          }}
        />
      }
    >
      <View className="gap-4 px-3 pt-1">
        <Pulse
          model={model}
          digest={report.data}
          windowHours={windowHours}
          onSlice={onSlice}
          onReport={onReport}
        />
        {stuck ? <HealthLine stats={stats} index={index} actions={actions} /> : null}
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
          startsOpen
          actions={actions}
          index={index}
          nowMs={nowMs}
          onChat={(task) => void chat(task)}
          onPickTask={() => onSlice("queued")}
        />
        <OwnedByYou entries={model.owned} actions={actions} onAll={() => onSlice("owned")} />
        <LineupHistory actions={actions} />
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
        {stuck ? null : <HealthLine stats={stats} index={index} actions={actions} />}
      </View>
    </ScrollView>
  );
}
