// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { taskGraphThread, taskNeighbors } from "@t3tools/client-runtime/state/factory-agent-graph";
import {
  deliveryPrLink,
  deliveryStageElapsed,
  isReleasePaused,
  overrideMutations,
  pendingOverrides,
  providerCommands,
  remainingMs,
  taskTurnLabel,
  troubledProviders,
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
import { focusTime } from "@t3tools/client-runtime/state/focus";
import {
  landmark,
  mergeTaskDetail,
  needsTaskDetail,
  phaseLabel,
  type GraphIndex,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import type {
  FactoryBoardProviderHealth,
  FactoryDigest,
  FactoryFounderOverride,
  FactoryGraphResponse,
} from "@t3tools/contracts/factory";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { Sheet } from "../../components/ui/Sheet";
import { cn } from "../../lib/cn";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";
import { TaskAgentGraph } from "./FactoryAgentGraph";
import { FactoryDecisionCard } from "./FactoryDecisionCard";
import { FactoryLineupView } from "./FactoryLineupView";
import {
  factoryPanel,
  PanelLink,
  PanelNote,
  PillButton,
  SectionHead,
  toneBorder,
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
import { FactoryLayer, usePageMinuteMs, type FactoryPage } from "./FactoryPageTabs";
import { nodeRun, runLabel, type FactoryRun } from "./factoryRun";
import { DeliveryRail } from "./FactoryTaskParts";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { FactoryHealthRow, FactoryHealthSheet, OwnerBadge } from "./TaskGraphOwnership";
import { DeadlinePill, LineupStrip, TurnsWarning } from "./TaskGraphTimeline";
import { factoryStats, taskOwner, type FactoryStats } from "./taskOwnership";
import { useTaskChat, warmTaskPress, type GraphActions } from "./taskGraphActions";

const RECEIPTS = 5;
const DECISIONS = 5;
const RUNNING = 4;
const SHIPPING = 3;

const overviews = new WeakMap<GraphIndex, FactoryOverviewModel>();

/** `factoryOverview`, built once per graph: the tab counts and every page read the same one. */
export function getCachedOverview(index: GraphIndex): FactoryOverviewModel {
  const cached = overviews.get(index);
  if (cached) return cached;
  const built = factoryOverview(index);
  overviews.set(index, built);
  return built;
}

/** One number, what it means right now, and a tap to the tasks behind it. */
function PulseCell({
  label,
  value,
  detail,
  tone = "neutral",
  onPress,
}: {
  label: string;
  value: number | null;
  detail: string;
  tone?: FactoryTone;
  onPress: () => void;
}) {
  const quiet = !value;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value ?? "not loaded"}, ${detail}`}
      className="min-h-[52px] min-w-0 flex-1 justify-center gap-0.5 px-2.5 py-1.5 active:bg-secondary"
      onPress={onPress}
    >
      <View className="flex-row items-baseline gap-1">
        <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
          {label}
        </Text>
        <Text
          className={cn(
            "text-base leading-5 font-t3-bold tabular-nums",
            quiet
              ? "text-foreground-muted"
              : tone === "neutral"
                ? "text-foreground"
                : toneText[tone],
          )}
        >
          {value ?? "–"}
        </Text>
      </View>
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

function Pulse({
  model,
  stats,
  digest,
  windowHours,
  onSlice,
  onReport,
}: {
  model: FactoryOverviewModel;
  /** The Factory's own totals, which also count what this graph does not list. */
  stats: FactoryStats;
  digest: FactoryDigest | null;
  windowHours: ReportWindow;
  onSlice: (slice: FactorySlice) => void;
  onReport: () => void;
}) {
  const messes = model.needs_you.filter(({ task }) => task.pauseKind === "mess_report").length;
  const paused = model.shipping.filter(({ task }) => isReleasePaused(task)).length;
  const sleeping = model.running.filter(({ task }) => task.state === "sleeping").length;
  const { label } = reportWindow(windowHours);
  return (
    <View accessibilityLabel="Factory pulse" className={factoryPanel}>
      <View className="flex-row">
        <PulseCell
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
          label="Owned by you"
          value={model.owned.length}
          detail="You move these"
          onPress={() => onSlice("owned")}
        />
        <View className="w-px bg-border" />
        <PulseCell
          label="Running"
          value={stats.running}
          tone="live"
          detail={sleeping ? `${sleeping} sleeping` : "Without you"}
          onPress={() => onSlice("running")}
        />
      </View>
      <View className="h-px bg-border" />
      <View className="flex-row">
        <PulseCell
          label="Shipping"
          value={model.shipping.length}
          tone={paused ? "attention" : "neutral"}
          detail={paused ? `${paused} paused` : "Review to live"}
          onPress={() => onSlice("shipping")}
        />
        <View className="w-px bg-border" />
        <PulseCell
          label="Queued"
          value={stats.queued}
          detail={model.waiting ? `${model.waiting} waiting` : "Next in line"}
          onPress={() => onSlice("queued")}
        />
        <View className="w-px bg-border" />
        <PulseCell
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
function NeedsYou({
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

function DailyReport({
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
            {error ? (
              <View className="flex-row items-center gap-2 border-b border-border py-1.5 pr-1.5 pl-3.5">
                <Text
                  accessibilityLiveRegion="polite"
                  className="min-w-0 flex-1 text-[13px] leading-[18px] text-danger-foreground"
                >
                  {`Couldn’t refresh. Showing the report from ${focusTime(digest.generatedAt, true)}.`}
                </Text>
                <Button size="compact" label="Retry" loading={isPending} onPress={refresh} />
              </View>
            ) : null}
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
function LiveGraph({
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
  const task = full ? mergeTaskDetail(listed, full) : listed;
  const run = nodeRun(task);
  if (!run) return null;
  const links = taskNeighbors(task, (id) => index.tasks.get(id), blockers);
  const chat = owner ? null : taskGraphThread(run, environmentId);
  const title = landmark(task);
  const acceptance = task.acceptance?.trim();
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
      <View className="flex-row flex-wrap gap-x-2 pl-[22px]">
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

/** One live task: whose it is, where it stands, and its pull request without opening it. */
function LiveRow({
  entry,
  expanded,
  index,
  actions,
  onToggle,
}: {
  entry: OverviewTask;
  expanded: boolean;
  index: GraphIndex;
  actions: GraphActions;
  onToggle: () => void;
}) {
  const { environmentId } = actions;
  const { task, owner } = entry;
  const title = landmark(task);
  const paused = isReleasePaused(task);
  const pr = deliveryPrLink(task);
  return (
    <>
      <View className="flex-row items-center pr-1">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          className="min-h-[52px] min-w-0 flex-1 flex-row items-center gap-2.5 py-2 pl-3.5 active:bg-secondary"
          {...warmTaskPress(environmentId, task.id)}
          onPress={onToggle}
        >
          <ToneDot tone={liveTone(task)} />
          <View className="min-w-0 flex-1 gap-0.5">
            <Text
              numberOfLines={expanded ? 2 : 1}
              className="text-sm leading-5 font-t3-medium text-foreground"
            >
              {title}
            </Text>
            <View className="flex-row items-center gap-1.5">
              <OwnerBadge compact owner={taskOwner(task, !!owner)} />
              <Text
                numberOfLines={1}
                className={cn(
                  "min-w-0 shrink text-xs leading-4 tabular-nums",
                  paused ? toneText.attention : "text-foreground-muted",
                )}
              >
                {[
                  task.state === "waiting_release"
                    ? waitLabel(task)
                    : task.state === "sleeping"
                      ? "Sleeping"
                      : (taskTurnLabel(task) ?? phaseLabel(entry.phase)),
                  owner,
                  task.project,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </View>
            <DeadlinePill task={task} />
            <TurnsWarning task={task} />
          </View>
        </Pressable>
        {task.state === "sleeping" && !owner && !actions.readOnly ? (
          <PillButton
            label="Wake"
            accessibilityLabel={`Wake ${title}`}
            disabled={actions.disabled}
            onPress={() =>
              void actions.submit({ environmentId, action: "wake_task", taskId: task.id })
            }
          />
        ) : null}
        {pr ? (
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={`Open pull request${pr.number === null ? "" : ` ${pr.number}`}: ${title}`}
            className="min-h-[44px] min-w-[44px] flex-row items-center justify-center gap-1 px-2 active:opacity-60"
            onPress={() => void tryOpenWebLink(pr.url, "pull-request")}
          >
            <SymbolView
              name={PullRequestGlyph.pullRequest}
              size={13}
              tintColorClassName="accent-foreground-muted"
            />
            {pr.number === null ? null : (
              <Text className="text-xs tabular-nums text-foreground-muted">{`#${pr.number}`}</Text>
            )}
          </Pressable>
        ) : null}
        <Pressable
          accessibilityElementsHidden
          importantForAccessibility="no"
          className="min-h-[44px] w-8 items-center justify-center active:opacity-60"
          onPress={onToggle}
        >
          <SymbolView
            name={expanded ? "chevron.up" : "chevron.down"}
            size={12}
            tintColorClassName="accent-foreground-muted"
          />
        </Pressable>
      </View>
      {expanded ? <LiveGraph entry={entry} index={index} actions={actions} /> : null}
    </>
  );
}

function LiveWork({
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
  const { running, shipping } = model;
  // Each kind keeps its own room, so a busy Factory never pushes its releases off the screen.
  const shown = [...running.slice(0, RUNNING), ...shipping.slice(0, SHIPPING)];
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
  return (
    <View>
      <SectionHead title="Running without you" count={running.length + shipping.length} />
      <View className={factoryPanel}>
        {shown.map((entry, at) => {
          const { id } = entry.task;
          return (
            <View key={id} className={at ? "border-t border-border" : undefined}>
              <LiveRow
                entry={entry}
                expanded={id === open}
                index={index}
                actions={actions}
                onToggle={() => setChosen(id === open ? null : id)}
              />
            </View>
          );
        })}
        {shown.length ? null : (
          <PanelNote>No agent is running. Queued work starts by itself as slots open.</PanelNote>
        )}
        {running.length > RUNNING ? (
          <PanelLink
            label={`${running.length - RUNNING} more running`}
            onPress={() => onSlice("running")}
          />
        ) : null}
        {shipping.length > SHIPPING ? (
          <PanelLink
            label={`${shipping.length - SHIPPING} more shipping`}
            onPress={() => onSlice("shipping")}
          />
        ) : null}
        <PanelLink label="Queue" detail={queue} onPress={() => onSlice("queued")} />
      </View>
    </View>
  );
}

const providerStatus: Record<
  FactoryBoardProviderHealth["status"],
  { readonly label: string; readonly tone: FactoryTone }
> = {
  healthy: { label: "Healthy", tone: "neutral" },
  throttled: { label: "Throttled", tone: "attention" },
  exhausted: { label: "Quota exhausted", tone: "critical" },
  paused: { label: "Paused", tone: "neutral" },
};
const providerCommandName = { pause: "Pause", resume: "Resume", reset: "Reset" } as const;

/** When a provider's quota comes back. It follows the clock alone. */
function ResetsIn({ at }: { at: string }) {
  const now = usePageMinuteMs();
  const remaining = remainingMs(at, now);
  if (remaining === null) return null;
  return (
    <Text className="text-xs tabular-nums text-foreground-muted">
      {remaining === 0
        ? "Reset due"
        : `Resets in ${deliveryStageElapsed(new Date(now).toISOString(), Date.parse(at))}`}
    </Text>
  );
}

/** Providers the fleet cannot fully use. Every task on one waits for it, so it is said once. */
function FleetTrouble({
  providers,
  actions,
}: {
  providers: readonly FactoryBoardProviderHealth[] | undefined;
  actions: GraphActions;
}) {
  const { environmentId } = actions;
  const troubled = troubledProviders(providers);
  if (!troubled.length) return null;
  return (
    <View
      accessibilityLabel="Provider quota"
      className={cn(
        "overflow-hidden rounded-2xl border bg-card",
        toneBorder[
          troubled.some(({ status }) => status === "exhausted") ? "critical" : "attention"
        ],
      )}
    >
      <View className="gap-0.5 px-3.5 pt-3 pb-2">
        <Text className="text-sm font-t3-bold text-foreground">Provider quota</Text>
        <Text className="text-xs text-foreground-muted">
          {`Work on ${troubled.length === 1 ? "this provider" : "these providers"} waits fleet-wide.`}
        </Text>
      </View>
      {troubled.map(({ providerId, status, resetsAt }) => (
        <View
          key={providerId}
          className="flex-row flex-wrap items-center gap-x-2 border-t border-border py-1 pr-2 pl-3.5"
        >
          <View className="min-w-[120px] flex-1 py-1">
            <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
              {providerId}
            </Text>
            <View className="flex-row flex-wrap gap-x-2">
              <Text className={cn("text-xs font-t3-medium", toneText[providerStatus[status].tone])}>
                {providerStatus[status].label}
              </Text>
              {resetsAt ? <ResetsIn at={resetsAt} /> : null}
            </View>
          </View>
          {actions.readOnly
            ? null
            : providerCommands(status).map((providerAction) => (
                <PillButton
                  key={providerAction}
                  label={providerCommandName[providerAction]}
                  accessibilityLabel={`${providerCommandName[providerAction]} ${providerId}`}
                  disabled={actions.disabled}
                  onPress={() =>
                    void actions.submit({
                      environmentId,
                      action: "provider_action",
                      providerId,
                      providerAction,
                    })
                  }
                />
              ))}
        </View>
      ))}
    </View>
  );
}

/** One request to step outside the Factory's rules, with everything approving it would run. */
function OverrideRequest({
  override,
  actions,
}: {
  override: FactoryFounderOverride;
  actions: GraphActions;
}) {
  const { environmentId } = actions;
  const { id } = override;
  const mutations = overrideMutations(override);
  const answer = (decision: "approve" | "reject") => {
    if (!id) return;
    Dialog.confirm({
      title: decision === "approve" ? "Approve this override?" : "Reject this override?",
      message: override.reason,
      confirmText: decision === "approve" ? "Approve" : "Reject",
      onConfirm: () =>
        void actions.submit({
          environmentId,
          action: "resolve_override",
          overrideId: id,
          decision,
        }),
    });
  };
  return (
    <View className="gap-3 border-b border-border pb-4">
      <Text selectable className="text-base font-t3-medium">
        {override.reason.trim() || "No reason was given."}
      </Text>
      {mutations.map(({ verb, fields }, at) => (
        // oxlint-disable-next-line react/no-array-index-key -- Mutations have no ids, run in this order and may repeat.
        <View key={at} className="gap-1 rounded-xl bg-secondary p-3">
          <Text selectable className="text-sm font-t3-bold">
            {verb}
          </Text>
          {fields.map(([name, value]) => (
            <Text key={name} selectable className="text-sm leading-5">
              <Text className="text-foreground-muted">{`${name} · `}</Text>
              {value}
            </Text>
          ))}
        </View>
      ))}
      {actions.readOnly || !id ? (
        <Text className="text-sm text-foreground-muted">
          {id ? "Read only" : "This request has no id yet, so it cannot be answered from here."}
        </Text>
      ) : (
        <View className="flex-row flex-wrap gap-2">
          <Button label="Reject" disabled={actions.disabled} onPress={() => answer("reject")} />
          <Button
            label="Approve"
            tone="primary"
            disabled={actions.disabled || !mutations.length}
            onPress={() => answer("approve")}
          />
        </View>
      )}
    </View>
  );
}

/** Founder overrides still waiting for an answer, one tap from answering them. */
function PendingOverrides({
  overrides,
  actions,
}: {
  overrides: readonly FactoryFounderOverride[];
  actions: GraphActions;
}) {
  const [open, setOpen] = useState(false);
  if (open && !overrides.length) setOpen(false);
  if (!overrides.length) return null;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        className={cn(
          "min-h-[48px] flex-row items-center gap-2.5 rounded-2xl border bg-card px-3.5 py-2 active:opacity-60",
          toneBorder.attention,
        )}
        onPress={() => setOpen(true)}
      >
        <SymbolView
          name="exclamationmark.shield"
          size={16}
          tintColorClassName="accent-adaptive-amber-700-300"
        />
        <View className="min-w-0 flex-1">
          <Text className={cn("text-sm font-t3-medium", toneText.attention)}>
            {counted(overrides.length, "founder override")}
          </Text>
          <Text numberOfLines={1} className="text-xs text-foreground-muted">
            {overrides[0]!.reason}
          </Text>
        </View>
        <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
      </Pressable>
      {open ? (
        <Sheet title="Founder overrides" onClose={() => setOpen(false)}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="gap-4 px-5 pt-3 pb-10"
          >
            {overrides.map((override, at) => (
              <OverrideRequest
                key={override.id ?? `unsaved:${at}`}
                override={override}
                actions={actions}
              />
            ))}
          </ScrollView>
        </Sheet>
      ) : null}
    </>
  );
}

/** The Factory's own health and the sheet behind it. Without its report the pulse says all there is. */
function HealthLine({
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

interface OverviewProps {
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
}: Pick<OverviewProps, "refreshing" | "onRefresh"> & { children: ReactNode }) {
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
}: Omit<OverviewProps, "page">) {
  const { environmentId } = actions;
  const report = useEnvironmentQuery(
    focusEnvironment.digest({ environmentId, input: { windowHours } }),
  );
  const chat = useTaskChat(actions);
  const model = getCachedOverview(index);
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
          model={model}
          stats={stats}
          digest={report.data}
          windowHours={windowHours}
          onSlice={onSlice}
          onReport={onReport}
        />
        <FleetTrouble providers={data.board?.providers} actions={actions} />
        <PendingOverrides
          overrides={pendingOverrides(data.board?.founderOverrides)}
          actions={actions}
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

/** The tasks with an agent or a release on them, one tap apart. */
function WorkStrip({
  rows,
  selected,
  select,
}: {
  rows: readonly { readonly node: Task; readonly task: FactoryRun }[];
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

function LiveAgents({ index, actions }: Pick<OverviewProps, "index" | "actions">) {
  const [chosen, setChosen] = useState<string>();
  const model = getCachedOverview(index);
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
 * The Factory's command center: vitals, decisions, the report and live agents on the overview, with
 * a view each for live agents and for the lineup and its history. A view opened once stays mounted,
 * so coming back to it finds the same rows open at the same place.
 */
export function FactoryOverview({ page, ...props }: OverviewProps) {
  const { index, actions, refreshing, onRefresh } = props;
  const [opened, setOpened] = useState<readonly OverviewProps["page"][]>([page]);
  if (!opened.includes(page)) setOpened([...opened, page]);
  return (
    <View className="flex-1">
      {opened.map((name) => (
        <FactoryLayer key={name} overlay visible={name === page}>
          {name === "overview" ? (
            <Overview {...props} />
          ) : name === "live" ? (
            <Page refreshing={refreshing} onRefresh={onRefresh}>
              <LiveAgents index={index} actions={actions} />
            </Page>
          ) : (
            <FactoryLineupView
              index={index}
              actions={actions}
              refreshing={refreshing}
              onRefresh={onRefresh}
            />
          )}
        </FactoryLayer>
      ))}
    </View>
  );
}
