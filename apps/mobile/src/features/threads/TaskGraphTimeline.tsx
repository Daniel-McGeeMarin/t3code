// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { TaskRing } from "./ThreadRing";
import { LegendList } from "@legendapp/list/react-native";
import { useIsFocused } from "@react-navigation/native";
import { factorySlices, type FactorySlice } from "@t3tools/client-runtime/state/factory-overview";
import { minuteTick } from "@t3tools/client-runtime/clock";
import { turnsAlert } from "@t3tools/client-runtime/state/factory-board";
import { focusCountdown, focusTime, taskRosterKey } from "@t3tools/client-runtime/state/focus";
import {
  bandLabel,
  clusterTone,
  clusterToneColors,
  dependencyWaitLabel,
  graphSubject,
  initialGraphFilter,
  inPipeline,
  isDependencyWaitingTask,
  pipelineCluster,
  landmark,
  linkedFactoryLabel,
  pipelineBlocking,
  taskBand,
  taskPhase,
  taskStarted,
  taskStatusLabel,
  teammate,
  type GraphIndex,
  type Task,
  type TaskBand,
  type TaskPhase,
} from "@t3tools/client-runtime/state/task-graph";
import { taskDomain, type FactoryGraphResponse, type TaskDomain } from "@t3tools/contracts/factory";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState, useSyncExternalStore } from "react";
import { Platform, Pressable, ScrollView, View, type TextInputInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { SearchField } from "../../components/ui/SearchField";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { minuteTickToEpochMs } from "../../lib/clock";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { cn } from "../../lib/cn";
import { useHardwareKeyboardCommand } from "../keyboard/hardwareKeyboardCommands";
import {
  buildFlow,
  deadlineEpoch,
  deadlineKind,
  lineupState,
  sliceOf,
  searchMatchesFor,
  taskBlockers,
  type Card,
  type Entry,
  type FlowFilter,
  type SearchHit,
  type SearchMatches,
} from "./taskGraphFlow";
import {
  FactorySearchExcerptLine,
  factorySearchExcerptLabel,
  SearchHighlight,
} from "./factory-search-match";
import { factoryHistoryLabels as searchLabels, factorySearchExcerpt } from "./factoryHistory";
import { OwnerBadge, TaskAsk, ownerLabel, useProgressDetail } from "./TaskGraphOwnership";
import { currentChat, nodeRun, runLabel, showTaskStatus, tapChat } from "./factoryRun";
import { TurnProgress } from "./FactoryTurns";
import { usePageMinuteMs, usePageVisible } from "./FactoryPageTabs";
import { useTaskChat, warmTaskPress, type GraphActions } from "./taskGraphActions";
import { RosterStepper } from "./ThreadFocus";

/** The same names the overview's numbers carry. */
export const sliceName: Record<FactorySlice, string> = {
  needs_you: "Needs you",
  owned: "Yours",
  running: "Running",
  shipping: "Shipping",
  queued: "Queued",
};

/** The server's search of linked chats and ledger decisions, for the query it last answered. */
export interface GraphSearchState {
  readonly matches: SearchMatches;
  readonly loading: boolean;
  /** The query `matches` answers, which trails the typed one while a request is out. */
  readonly query: string;
  /** Loads the next page of server results, when there is one. */
  readonly more?: (() => void) | null;
}

const livePhase = (phase: TaskPhase) =>
  phase === "working" || phase === "starting" || phase === "proving";

/** The color of a Factory cluster, the same on its filter chip and on every card in it. */
function useClusterColor() {
  const { colorScheme } = useControlTheme();
  return (name: string | null | undefined) => {
    const tone = clusterTone(name);
    return tone ? clusterToneColors[tone][colorScheme === "dark" ? "dark" : "light"] : null;
  };
}

/** One glyph and label per state, so a running chat never looks like a task nobody has started. */
function StatusLine({
  node,
  blockers,
  short = false,
}: {
  node: Task;
  blockers: number;
  short?: boolean;
}) {
  const m = useMessages();
  const phase = taskPhase(node, blockers > 0);
  const waiting = phase === "blocked" && isDependencyWaitingTask(node, blockers);
  const alarming = phase === "blocked" && !waiting;
  const done = phase === "completed";
  const unstarted = !done && !taskStarted(node, phase) && phase !== "blocked" && phase !== "parked";
  const tint =
    done || phase === "review"
      ? "accent-adaptive-emerald-700-300"
      : livePhase(phase)
        ? "accent-primary"
        : alarming
          ? "accent-adaptive-amber-700-300"
          : "accent-foreground-muted";
  const symbol: AppSymbolName = done
    ? "checkmark"
    : alarming
      ? "exclamationmark.triangle"
      : waiting || phase === "parked"
        ? "clock"
        : unstarted
          ? "circle.dashed"
          : "circle.fill";
  return (
    <View className="min-w-0 shrink flex-row items-center gap-1.5">
      {livePhase(phase) ? (
        <AppActivityIndicator size="small" colorClassName="accent-primary" />
      ) : (
        <SymbolView
          name={symbol}
          size={symbol === "circle.fill" ? 8 : 12}
          tintColorClassName={tint}
        />
      )}
      <Text
        numberOfLines={1}
        className={cn(
          "shrink text-xs font-t3-medium text-foreground-muted",
          alarming && "text-adaptive-amber-700-300",
          livePhase(phase) && "text-primary-text",
          (phase === "review" || done) && "text-adaptive-emerald-700-300",
        )}
      >
        {waiting
          ? dependencyWaitLabel(blockers)
          : taskStatusLabel(node, { phase, blockers, short }, m)}
      </Text>
    </View>
  );
}

/** A 44dp pill that is one of a set (radio) or an independent filter (checkbox). */
export function Chip({
  role,
  label,
  checked,
  disabled = false,
  accessibilityLabel,
  dot,
  onPress,
}: {
  role: "radio" | "checkbox";
  /** A cluster's color, shown ahead of the label. */
  dot?: string | null;
  label: string;
  accessibilityLabel?: string;
  checked: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      accessibilityState={{ checked, disabled }}
      className={cn(
        "min-h-[44px] min-w-[44px] flex-row items-center justify-center gap-1.5 rounded-full bg-secondary px-3.5 active:opacity-60",
        checked && "bg-primary/15",
        disabled && "opacity-50",
      )}
      onPress={onPress}
    >
      {role === "checkbox" ? (
        <SymbolView
          name={checked ? "checkmark.circle.fill" : "circle"}
          size={16}
          tintColorClassName={checked ? "accent-primary" : "accent-foreground-muted"}
        />
      ) : null}
      {dot ? <View className="size-2 rounded-full" style={{ backgroundColor: dot }} /> : null}
      <Text
        className={checked ? "text-sm font-t3-medium text-primary-text" : "text-sm text-foreground"}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** A dense filter pill: 32pt tall inside a 44pt row, so a row of them stays thumb-sized. */
export function FilterPill({
  label,
  count,
  active,
  tone = "neutral",
  dot,
  icon,
  accessibilityLabel,
  onPressIn,
  onPress,
}: {
  label: string;
  count?: number;
  active: boolean;
  tone?: "neutral" | "overdue" | "soon";
  dot?: string | null;
  icon?: AppSymbolName;
  accessibilityLabel?: string;
  onPressIn?: () => void;
  onPress: () => void;
}) {
  const text =
    tone === "overdue"
      ? "text-adaptive-rose-600-400"
      : tone === "soon"
        ? "text-adaptive-amber-700-300"
        : active
          ? "text-primary-text"
          : "text-foreground-muted";
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={accessibilityLabel ?? (count === undefined ? label : `${label} ${count}`)}
      accessibilityState={{ checked: active }}
      className="min-h-[44px] justify-center active:opacity-60"
      onPressIn={onPressIn}
      onPress={onPress}
    >
      <View
        className={cn(
          "h-8 flex-row items-center gap-1.5 rounded-full border px-3",
          tone === "overdue"
            ? active
              ? "border-adaptive-rose-600-400 bg-adaptive-rose-600-400/20"
              : "border-adaptive-rose-600-400/35 bg-adaptive-rose-600-400/10"
            : tone === "soon"
              ? active
                ? "border-adaptive-amber-700-300 bg-adaptive-amber-700-300/20"
                : "border-adaptive-amber-700-300/35 bg-adaptive-amber-700-300/10"
              : active
                ? "border-primary/40 bg-primary/15"
                : "border-transparent bg-secondary",
        )}
      >
        {icon ? (
          <SymbolView
            name={active && tone !== "neutral" ? "xmark" : icon}
            size={13}
            tintColorClassName={
              tone === "overdue"
                ? "accent-adaptive-rose-600-400"
                : tone === "soon"
                  ? "accent-adaptive-amber-700-300"
                  : "accent-foreground-muted"
            }
          />
        ) : null}
        {dot ? <View className="size-2 rounded-full" style={{ backgroundColor: dot }} /> : null}
        <Text
          numberOfLines={1}
          className={cn("max-w-[160px] text-[13px]", text, active && "font-t3-medium")}
        >
          {label}
        </Text>
        {count === undefined ? null : (
          <Text className={cn("text-[13px] font-t3-medium tabular-nums", text)}>{count}</Text>
        )}
      </View>
    </Pressable>
  );
}

function PriorityPill({ task }: { task: Task }) {
  const priority = task.effectivePriority.toLowerCase();
  return (
    <Text
      className={cn(
        "shrink-0 overflow-hidden rounded px-1.5 py-px text-[11px] leading-[15px] font-t3-bold tabular-nums",
        priority === "p0"
          ? "bg-adaptive-rose-600-400/15 text-adaptive-rose-600-400"
          : priority === "p1"
            ? "bg-adaptive-amber-700-300/15 text-adaptive-amber-700-300"
            : "bg-subtle-strong text-foreground-muted",
      )}
    >
      {priority.toUpperCase()}
    </Text>
  );
}

const holdClock = () => () => undefined;

/**
 * The clock for what a deadline decides: order, color and filters. It changes only when a task
 * crosses into its last day or past its deadline, so a list does not redraw every minute.
 */
export function useDeadlineEpoch(index: GraphIndex) {
  const read = () => deadlineEpoch(index, minuteTickToEpochMs(minuteTick.getSnapshot()));
  return useSyncExternalStore(usePageVisible() ? minuteTick.subscribe : holdClock, read, read);
}

const dueDate = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "America/Los_Angeles",
});

/** Overdue reads crimson with how late, the last day reads amber with the hour, the rest a date. */
export function DeadlinePill({ task }: { task: Task }) {
  const gt = useGT();
  const m = useMessages();
  // It follows the clock alone, so the row around it does not.
  const nowMs = usePageMinuteMs();
  const kind = deadlineKind(task, nowMs);
  const at = task.deadlineAt;
  if (!kind || !at) return null;
  const now = new Date(nowMs).toISOString();
  const countdown = focusCountdown(at, now, m);
  if (!countdown) return null;
  const hoursLate = Math.floor((nowMs - Date.parse(at)) / 3_600_000);
  const label =
    kind === "overdue"
      ? hoursLate >= 24 && hoursLate < 48
        ? gt`Overdue · ${{ hours: hoursLate }}h late`
        : gt`Overdue · ${{ late: countdown.text }}`
      : kind === "due_soon"
        ? gt`Due ${{ when: countdown.text }} · ${{ time: focusTime(at) }} PT`
        : gt`Due ${{ date: dueDate.format(Date.parse(at)) }}`;
  return (
    <View
      accessibilityLabel={label + " · " + countdown.title}
      className={cn(
        "flex-row items-center gap-1 self-start rounded-full px-2 py-0.5",
        kind === "overdue"
          ? "bg-adaptive-rose-600-400/15"
          : kind === "due_soon"
            ? "bg-adaptive-amber-700-300/15"
            : "bg-secondary",
      )}
    >
      <SymbolView
        name={kind === "upcoming" ? "calendar.badge.clock" : "clock"}
        size={11}
        tintColorClassName={
          kind === "overdue"
            ? "accent-adaptive-rose-600-400"
            : kind === "due_soon"
              ? "accent-adaptive-amber-700-300"
              : "accent-foreground-muted"
        }
      />
      <Text
        numberOfLines={1}
        className={cn(
          "text-[11px] leading-[15px] font-t3-medium tabular-nums",
          kind === "overdue"
            ? "text-adaptive-rose-600-400"
            : kind === "due_soon"
              ? "text-adaptive-amber-700-300"
              : "text-foreground-muted",
        )}
      >
        {label}
      </Text>
    </View>
  );
}

/** A card action: a 32pt pill inside a 44pt target. */
function CardButton({
  label,
  accessibilityLabel,
  icon,
  trailingIcon,
  tone = "neutral",
  disabled = false,
  onPress,
}: {
  label: string;
  accessibilityLabel: string;
  icon?: AppSymbolName;
  trailingIcon?: AppSymbolName;
  tone?: "neutral" | "primary" | "member";
  disabled?: boolean;
  onPress: () => void;
}) {
  const text =
    tone === "primary"
      ? "text-primary-foreground"
      : tone === "member"
        ? "text-adaptive-emerald-700-300"
        : "text-foreground";
  const tint =
    tone === "primary"
      ? "accent-primary-foreground"
      : tone === "member"
        ? "accent-adaptive-emerald-700-300"
        : "accent-foreground";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      className="min-h-[44px] justify-center active:opacity-60"
      onPress={onPress}
    >
      <View
        className={cn(
          "h-8 flex-row items-center gap-1 rounded-full px-3",
          tone === "primary"
            ? "bg-primary"
            : tone === "member"
              ? "bg-adaptive-emerald-700-300/15"
              : "bg-secondary",
          disabled && "opacity-45",
        )}
      >
        {icon ? <SymbolView name={icon} size={12} tintColorClassName={tint} /> : null}
        <Text numberOfLines={1} className={cn("text-[13px] leading-[17px] font-t3-medium", text)}>
          {label}
        </Text>
        {trailingIcon ? (
          <SymbolView name={trailingIcon} size={11} tintColorClassName={tint} />
        ) : null}
      </View>
    </Pressable>
  );
}

/** The amber mark of a Factory task that holds up delivery. */
export function BlockingBadge({ task }: { task: Task }) {
  return pipelineBlocking(task) ? (
    <Text className="shrink-0 overflow-hidden rounded bg-adaptive-amber-700-300/15 px-1.5 py-px text-[11px] leading-[15px] font-t3-medium text-adaptive-amber-700-300">
      Blocking
    </Text>
  ) : null;
}

/** The amber note of a task that keeps taking turns. It warns; the task keeps running. */
export function TurnsWarning({ task }: { task: Task }) {
  const alert = turnsAlert(nodeRun(task) ?? task);
  return alert ? (
    <Text
      numberOfLines={1}
      className="shrink text-xs font-t3-medium tabular-nums text-adaptive-amber-700-300"
    >
      {alert.label}
    </Text>
  ) : null;
}

/** Whether a task is first in line for the next free slot, by either of the two ways to pin it. */
const queuePinned = (task: Task, lineup: GraphActions["lineup"]) =>
  !!task.queueTopAt || !!lineup.settings.queuePinned?.includes(taskRosterKey(task.id));

interface CardHandlers {
  readonly environmentId: EnvironmentId;
  readonly pick: (id: string) => void;
  readonly chat: (task: Task) => void;
  readonly toggleLineup: (task: Task) => void;
  readonly open: (ref: ScopedThreadRef) => void;
  readonly wake: (task: Task) => void;
}

function ChatButton({
  entry,
  band,
  readOnly,
  busy,
  opensChat,
  handlers,
}: {
  entry: Entry;
  band: TaskBand;
  readOnly: boolean;
  busy: boolean;
  /** The card itself already opens the chat, so the button leads to the details. */
  opensChat: boolean;
  handlers: CardHandlers;
}) {
  const gt = useGT();
  const { task, owner } = entry;
  if (opensChat)
    return (
      <CardButton
        label="Details"
        accessibilityLabel={`Open task: ${landmark(task)}`}
        icon="info.circle"
        onPress={() => handlers.pick(task.id)}
      />
    );
  if (owner) return null;
  const run = nodeRun(task);
  if (run && showTaskStatus(run, handlers.environmentId)) return null;
  const start = !currentChat(run ?? task, handlers.environmentId);
  if (run?.state && start) return null;
  if (start && (readOnly || entry.phase === "completed")) return null;
  const title = landmark(task);
  return (
    <CardButton
      label={start ? gt({ context: "verb, start an agent on this task" })`Start` : gt`Chat`}
      accessibilityLabel={start ? gt`Start ${{ title }}` : gt`Open chat for ${{ title }}`}
      icon={start ? "play.fill" : "bubble.left"}
      tone={start && band === "frontier" ? "primary" : "neutral"}
      disabled={busy || (start && band !== "frontier")}
      onPress={() => handlers.chat(task)}
    />
  );
}

function ChildRow({
  entry,
  index,
  handlers,
}: {
  entry: Entry;
  index: GraphIndex;
  handlers: CardHandlers;
}) {
  const { task } = entry;
  const run = nodeRun(task);
  const chat = tapChat(task, index, handlers.environmentId);
  const details = () => handlers.pick(task.id);
  const waitingBlockers = isDependencyWaitingTask(task, entry.blockers.length)
    ? entry.blockers.length
    : undefined;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={task.title}
      // VoiceOver cannot focus the turn pill inside the row.
      accessibilityActions={chat ? [{ name: "details", label: "Details" }] : undefined}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === "details") details();
      }}
      className="min-h-[44px] flex-row items-center gap-2 py-1.5 pr-3 active:bg-secondary"
      style={{ paddingLeft: 14 + 12 * Math.min(4, entry.level) }}
      {...warmTaskPress(handlers.environmentId, task.id, chat)}
      onPress={() => (chat ? handlers.open(chat) : details())}
    >
      <View className="min-w-0 flex-1 gap-1">
        <Text
          numberOfLines={1}
          className={cn(
            "text-sm text-foreground",
            entry.phase === "completed" && "text-foreground-muted",
          )}
        >
          {landmark(task)}
        </Text>
        {run ? (
          <TurnProgress
            task={run}
            waitingBlockers={waitingBlockers}
            {...(chat ? { onPress: details } : {})}
          />
        ) : null}
        {entry.deadline && entry.deadline !== "upcoming" ? <DeadlinePill task={task} /> : null}
      </View>
      {entry.ownership === "escalated" && entry.phase !== "completed" ? (
        <OwnerBadge owner="escalated" compact />
      ) : null}
      {!run ? <StatusLine node={task} blockers={entry.blockers.length} short /> : null}
      {entry.phase === "completed" ? null : <PriorityPill task={task} />}
    </Pressable>
  );
}

function TaskCard({
  card,
  band,
  index,
  slot,
  pinned,
  readOnly,
  busy,
  handlers,
  clusterColor,
  hit,
}: {
  card: Card;
  /** What a search matched on this card. */
  hit?: SearchHit | undefined;
  band: TaskBand;
  index: GraphIndex;
  slot: ReturnType<typeof lineupState> | null;
  /** First in line for the next free slot. */
  pinned: boolean;
  readOnly: boolean;
  busy: boolean;
  handlers: CardHandlers;
  clusterColor: (name: string | null | undefined) => string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const progressDetail = useProgressDetail();
  const { task, phase, children, owner, ownership, factory, deadline } = card;
  const done = phase === "completed";
  const escalated = ownership === "escalated";
  // Personal work is always a person's. Only an escalation says something new there.
  const owned = escalated || taskDomain(task) === "factory";
  // The question a task waits on says more than its description does.
  const run = nodeRun(task);
  const detail = run?.state ? null : progressDetail(task);
  const title = landmark(task);
  const project = task.project?.trim();
  const cluster = taskDomain(task) === "factory" ? project : null;
  const tone = clusterColor(cluster);
  const label =
    [owner, inPipeline(task) ? gt`Factory` : project].filter(Boolean).join(" · ") ||
    (task.kind === "goal"
      ? gt({ context: "task kind badge" })`Goal`
      : task.kind === "lever"
        ? gt`Core lever`
        : "");
  const kindIcon: AppSymbolName | null =
    task.kind === "lever"
      ? "bolt.circle"
      : task.kind === "goal"
        ? "target"
        : task.kind === "incident"
          ? "flame"
          : null;
  const excerpt = hit ? factorySearchExcerpt(hit.hint, hit.serverMatch) : undefined;
  // A hit inside a chat opens that chat, which can be an earlier turn than the task's current one.
  const matchedThread =
    excerpt && excerpt.source !== "field" && hit?.serverMatch?.threadId
      ? {
          environmentId: hit.serverMatch.environmentId ?? handlers.environmentId,
          threadId: hit.serverMatch.threadId,
        }
      : null;
  const matchRow =
    excerpt && matchedThread ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${searchLabels.openMatchedChat}: ${title}`}
        accessibilityHint={factorySearchExcerptLabel(excerpt)}
        className="min-h-[44px] flex-row items-center gap-2 pr-3 pl-3.5 active:bg-secondary"
        onPress={() => handlers.open(matchedThread)}
      >
        <SymbolView name="bubble.left" size={13} tintColorClassName="accent-foreground-muted" />
        <FactorySearchExcerptLine excerpt={excerpt} className="min-w-0 flex-1" />
        <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
      </Pressable>
    ) : null;
  const matchLine =
    excerpt && !matchedThread ? <FactorySearchExcerptLine excerpt={excerpt} /> : null;
  const titleClassName = cn(
    "text-[15px] leading-5 font-t3-bold text-foreground",
    band === "blocked" && "text-foreground-muted",
  );
  const chat = tapChat(task, index, handlers.environmentId);
  const details = () => handlers.pick(task.id);
  const tap = () => (chat ? handlers.open(chat) : details());
  const inLineup = slot === "in";
  const warm = warmTaskPress(handlers.environmentId, task.id, chat);
  const sleeping = !owner && !readOnly && run?.state === "sleeping";
  const waiting = isDependencyWaitingTask(task, card.blockers.length);
  const waitingBlockers = waiting ? card.blockers.length : undefined;
  const progress = run ? (
    <TurnProgress
      task={run}
      waitingBlockers={waitingBlockers}
      {...(chat ? { onPress: details } : {})}
    />
  ) : null;
  const action = (
    <ChatButton
      entry={card}
      band={band}
      readOnly={readOnly}
      busy={busy}
      opensChat={!!chat}
      handlers={handlers}
    />
  );
  const opens = Math.max(task.unlocksCount, card.downstream.length);
  const urgent = deadline === "overdue" || deadline === "due_soon";
  const lineupButton =
    slot && !readOnly ? (
      <CardButton
        label={inLineup ? gt`In lineup` : slot === "full" ? gt`Lineup full` : gt`Lineup`}
        accessibilityLabel={
          inLineup
            ? gt`Remove ${{ title }} from the lineup`
            : slot === "full"
              ? gt`Lineup full`
              : gt`Add ${{ title }} to the lineup`
        }
        {...(inLineup ? { trailingIcon: "xmark" as const } : { icon: "plus" as const })}
        tone={inLineup ? "member" : "neutral"}
        disabled={busy || slot === "full"}
        onPress={() => handlers.toggleLineup(task)}
      />
    ) : inLineup ? (
      <Text className="rounded-full bg-adaptive-emerald-700-300/15 px-2.5 py-1 text-xs font-t3-medium text-adaptive-emerald-700-300">
        {gt`In lineup`}
      </Text>
    ) : null;
  return (
    <View
      className={cn(
        "mx-3 mb-2 overflow-hidden rounded-2xl border bg-card",
        deadline === "overdue"
          ? "border-adaptive-rose-600-400/55"
          : deadline === "due_soon" || escalated
            ? "border-adaptive-amber-700-300/45"
            : livePhase(phase)
              ? "border-primary/45"
              : "border-border",
        owner && "border-dashed",
        done && "bg-transparent",
      )}
    >
      <TaskRing task={task} environmentId={handlers.environmentId} />
      {/* Urgency owns the edge. Without a deadline it carries the cluster's color. */}
      {deadline === "overdue" || deadline === "due_soon" || tone ? (
        <View
          pointerEvents="none"
          className={cn(
            "absolute inset-y-0 left-0 w-[3px]",
            deadline === "overdue"
              ? "bg-adaptive-rose-600-400"
              : deadline === "due_soon"
                ? "bg-adaptive-amber-700-300"
                : undefined,
          )}
          style={urgent || !tone ? undefined : { backgroundColor: tone }}
        />
      ) : null}
      {done ? (
        <>
          <View className="min-h-[44px] flex-row items-center gap-2 pl-3.5 pr-2">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={[task.title, excerpt && factorySearchExcerptLabel(excerpt)]
                .filter(Boolean)
                .join(" · ")}
              className="min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2 active:opacity-60"
              {...warm}
              onPress={tap}
            >
              <SymbolView
                name="checkmark"
                size={13}
                tintColorClassName="accent-adaptive-emerald-700-300"
              />
              <View className="min-w-0 flex-1 gap-1 py-1">
                <Text numberOfLines={1} className="text-sm text-foreground">
                  <SearchHighlight
                    text={title}
                    ranges={hit?.ranges}
                    className="text-sm text-foreground"
                  />
                </Text>
                {progress}
                {matchLine}
              </View>
              <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">
                {focusTime(task.doneAt ?? task.updatedAt, true)}
              </Text>
            </Pressable>
            {action}
          </View>
          {matchRow}
        </>
      ) : (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={[
              task.title,
              task.effectivePriority.toUpperCase(),
              pipelineBlocking(task) ? "Blocking" : "",
              pinned ? "Pinned next" : "",
              owned ? ownerLabel(ownership) : "",
              label,
              run
                ? runLabel(run, waitingBlockers)
                : waiting
                  ? dependencyWaitLabel(card.blockers.length)
                  : taskStatusLabel(task, { phase, blockers: card.blockers.length }, m),
              run?.humanQuestion,
              excerpt && factorySearchExcerptLabel(excerpt),
            ]
              .filter(Boolean)
              .join(" · ")}
            accessibilityHint={chat ? "Opens the task’s chat" : gt`Task details`}
            className="gap-1.5 pt-2.5 pr-3 pb-1 pl-3.5 active:bg-secondary"
            {...warm}
            onPress={tap}
          >
            <View className="flex-row items-center gap-1.5">
              <PriorityPill task={task} />
              <BlockingBadge task={task} />
              {pinned ? (
                <SymbolView name="pin" size={11} tintColorClassName="accent-primary" />
              ) : null}
              {owned ? <OwnerBadge owner={ownership} /> : null}
              {kindIcon ? (
                <SymbolView
                  name={kindIcon}
                  size={13}
                  tintColorClassName={
                    task.kind === "goal" ? "accent-primary" : "accent-adaptive-amber-700-300"
                  }
                />
              ) : null}
              {tone ? (
                <View className="size-2 rounded-full" style={{ backgroundColor: tone }} />
              ) : null}
              <Text
                numberOfLines={1}
                className="min-w-0 flex-1 text-xs font-t3-medium text-foreground-muted"
              >
                {label}
              </Text>
              {!run ? <StatusLine node={task} blockers={card.blockers.length} /> : null}
            </View>
            {deadline ? <DeadlinePill task={task} /> : null}
            <Text numberOfLines={2} className={titleClassName}>
              <SearchHighlight
                text={title}
                ranges={hit?.ranges}
                className={titleClassName}
                highlightClassName="text-primary-text"
              />
            </Text>
            {progress}
            <TurnsWarning task={task} />
            {matchLine}
            {escalated ? (
              <TaskAsk task={task} teammateName={owner} />
            ) : card.preview && !excerpt ? (
              // The excerpt already says why this card is here, so it takes the preview's place.
              <Text numberOfLines={2} className="text-xs leading-[17px] text-foreground-muted">
                {card.preview}
              </Text>
            ) : null}
          </Pressable>
          {matchRow}
          {card.blockers.length ? (
            <View
              accessibilityLabel={gt`Waiting on`}
              className="flex-row flex-wrap items-center gap-x-1.5 pr-3 pl-3.5"
            >
              {card.blockers.map((id) => {
                const source = index.tasks.get(id);
                return source ? (
                  <Pressable
                    key={id}
                    accessibilityRole="button"
                    accessibilityLabel={gt`Waiting on ${{ title: landmark(source) }}`}
                    className="min-h-[44px] max-w-full justify-center active:opacity-60"
                    onPress={() => handlers.pick(id)}
                  >
                    <View
                      className={cn(
                        "h-7 flex-row items-center gap-1 rounded-full border px-2.5",
                        waiting
                          ? "border-border bg-secondary"
                          : "border-adaptive-amber-700-300/35 bg-adaptive-amber-700-300/10",
                      )}
                    >
                      <SymbolView
                        name="arrow.up"
                        size={11}
                        tintColorClassName={
                          waiting ? "accent-foreground-muted" : "accent-adaptive-amber-700-300"
                        }
                      />
                      <Text
                        numberOfLines={1}
                        className={cn(
                          "max-w-[220px] text-xs",
                          waiting ? "text-foreground-muted" : "text-adaptive-amber-700-300",
                        )}
                      >
                        {landmark(source)}
                      </Text>
                    </View>
                  </Pressable>
                ) : null;
              })}
              {card.blockers.some((id) => !index.tasks.has(id)) ? (
                <Text className="text-xs text-foreground-muted">
                  {gt`${{ count: card.blockers.filter((id) => !index.tasks.has(id)).length }} unavailable`}
                </Text>
              ) : null}
            </View>
          ) : null}
          <View className="min-h-[44px] flex-row items-center gap-2 pr-2 pl-3.5">
            {factory ? (
              <Text
                numberOfLines={1}
                className={cn(
                  "shrink text-xs font-t3-medium text-foreground-muted",
                  factory.done === factory.total && "text-adaptive-emerald-700-300",
                )}
              >
                {linkedFactoryLabel(factory, m)}
              </Text>
            ) : null}
            {opens > 0 ? (
              <View className="shrink-0 flex-row items-center gap-1">
                <SymbolView
                  name="arrow.triangle.branch"
                  size={12}
                  tintColorClassName="accent-adaptive-blue-600-400"
                />
                <Text className="text-xs tabular-nums text-adaptive-blue-600-400">
                  {gt`Unlocks ${{ count: opens }}`}
                </Text>
              </View>
            ) : null}
            {detail ? (
              <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">
                {detail}
              </Text>
            ) : null}
            <View className="min-w-0 flex-1" />
            {sleeping ? (
              <CardButton
                label="Wake"
                accessibilityLabel={`Wake ${title}`}
                icon="sun.max"
                disabled={busy}
                onPress={() => handlers.wake(task)}
              />
            ) : null}
            {lineupButton}
            {action}
          </View>
        </>
      )}
      {children.length ? (
        <View
          accessibilityLabel={gt`Subtasks of ${{ title: task.title }}`}
          className="border-t border-border"
        >
          {children.map((entry) => (
            <ChildRow key={entry.task.id} entry={entry} index={index} handlers={handlers} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** How many slots are filled, with the controls that fill, grow and shrink the lineup. */
export function LineupControls({ actions }: { actions: GraphActions }) {
  const gt = useGT();
  const { lineup, readOnly } = actions;
  const { roster } = lineup;
  return (
    <>
      {!readOnly && lineup.canFill ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Fill empty slots from the queue`}
          className="min-h-[44px] items-center justify-center px-1 active:opacity-60"
          onPress={lineup.fill}
        >
          <View className="rounded-full bg-primary/15 px-3 py-1">
            <Text className="text-xs font-t3-medium text-primary-text">{gt`Fill`}</Text>
          </View>
        </Pressable>
      ) : null}
      {readOnly ? (
        <Text
          className="pr-3 text-sm font-t3-medium tabular-nums text-foreground-muted"
          accessibilityLabel={gt`${{ filled: roster.filled }} of ${{ size: roster.size }} lineup slots filled`}
        >
          {roster.filled}/{roster.size}
        </Text>
      ) : (
        <RosterStepper size={roster.size} filled={roster.filled} onResize={lineup.resize} />
      )}
    </>
  );
}

export type LineupMember = GraphActions["lineup"]["members"][number];

/** One filled slot: its task or chat, its urgency, and one tap to open or free it. */
export function LineupSlot({
  member: { key, row },
  at,
  actions,
  index,
  epoch,
  onChat,
}: {
  member: LineupMember;
  at: number;
  actions: GraphActions;
  index: GraphIndex;
  epoch: number;
  onChat: (task: Task) => void;
}) {
  const gt = useGT();
  const { environmentId, lineup, readOnly } = actions;
  const task = key.startsWith("node:") ? index.tasks.get(key.slice(5)) : undefined;
  const run = task && nodeRun(task);
  const kind = task && deadlineKind(task, epoch);
  const thread = row?.kind === "thread" ? row.thread : null;
  const title = task
    ? landmark(task)
    : row?.kind === "task"
      ? row.landmark || row.title
      : (thread?.title ?? gt`Outside Factory`);
  const due =
    task?.deadlineAt && kind && kind !== "upcoming"
      ? kind === "overdue"
        ? gt`Overdue · ${{ time: focusTime(task.deadlineAt, true) }}`
        : gt`Due soon · ${{ time: focusTime(task.deadlineAt, true) }}`
      : null;
  const blockers = task ? taskBlockers(task, index).length : 0;
  const waitingBlockers = task && isDependencyWaitingTask(task, blockers) ? blockers : undefined;
  const external = task ? teammate(task, index) : null;
  const chat = task && tapChat(task, index, environmentId);
  const details = task && chat ? () => actions.pick(task.id) : undefined;
  return (
    <View className="min-h-[44px] flex-row items-center pl-3.5 pr-1">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Slot ${{ slot: at + 1 }}: ${{ title }}`}
        accessibilityHint={due ?? undefined}
        disabled={!task && !thread}
        className="min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2 active:opacity-60"
        {...(task ? warmTaskPress(environmentId, task.id, chat) : {})}
        onPress={() => {
          if (chat) actions.open(chat);
          else if (task) actions.pick(task.id);
          else if (thread)
            actions.open({ environmentId: thread.environmentId, threadId: thread.id });
        }}
      >
        <Text className="w-5 font-mono text-xs tabular-nums text-foreground-muted">
          {String(at + 1).padStart(2, "0")}
        </Text>
        <View className="min-w-0 flex-1 gap-1 py-1">
          <View className="flex-row items-center gap-1.5">
            <Text numberOfLines={1} className="min-w-0 shrink text-sm text-foreground">
              {title}
            </Text>
            {task ? <BlockingBadge task={task} /> : null}
            {task && queuePinned(task, lineup) ? (
              <View accessible accessibilityLabel="Pinned next">
                <SymbolView name="pin" size={11} tintColorClassName="accent-primary" />
              </View>
            ) : null}
          </View>
          {run ? (
            <TurnProgress
              task={run}
              waitingBlockers={waitingBlockers}
              {...(details ? { onPress: details } : {})}
            />
          ) : null}
          {task && kind ? <DeadlinePill task={task} /> : null}
          {task ? <TurnsWarning task={task} /> : null}
        </View>
      </Pressable>
      {task && !external && !readOnly && run?.state === "sleeping" ? (
        <CardButton
          label="Wake"
          accessibilityLabel={`Wake ${title}`}
          disabled={actions.disabled}
          onPress={() =>
            void actions.submit({ environmentId, action: "wake_task", taskId: task.id })
          }
        />
      ) : null}
      {details ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open task: ${title}`}
          className="size-[44px] items-center justify-center active:opacity-60"
          onPress={details}
        >
          <SymbolView name="info.circle" size={15} tintColorClassName="accent-foreground-muted" />
        </Pressable>
      ) : task && !external && currentChat(run ?? task, environmentId) ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open chat for ${{ title }}`}
          disabled={actions.disabled && !readOnly}
          className="size-[44px] items-center justify-center active:opacity-60"
          onPress={() => onChat(task)}
        >
          <SymbolView name="bubble.left" size={15} tintColorClassName="accent-foreground-muted" />
        </Pressable>
      ) : null}
      {readOnly ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Remove ${{ title }} from the lineup`}
          className="size-[44px] items-center justify-center active:opacity-60"
          onPress={() => lineup.remove(key)}
        >
          <SymbolView name="xmark" size={13} tintColorClassName="accent-foreground-muted" />
        </Pressable>
      )}
    </View>
  );
}

export function EmptySlot({
  at,
  readOnly,
  onPickTask,
}: {
  at: number;
  readOnly: boolean;
  /** Where an empty slot leads. Without it the tasks to add are already on this screen. */
  onPickTask?: (() => void) | undefined;
}) {
  return (
    <Pressable
      accessibilityRole={onPickTask ? "button" : "text"}
      disabled={!onPickTask}
      className="mx-2.5 my-1 min-h-[44px] flex-row items-center gap-2 rounded-xl border border-dashed border-border px-3 active:opacity-60"
      onPress={() => onPickTask?.()}
    >
      <Text className="w-5 font-mono text-xs tabular-nums text-foreground-muted">
        {String(at + 1).padStart(2, "0")}
      </Text>
      <Text numberOfLines={1} className="min-w-0 flex-1 text-[13px] text-foreground-muted">
        {readOnly
          ? "Empty slot"
          : onPickTask
            ? "Empty slot. Pick a task"
            : "Empty slot. Tap + Lineup on a task below."}
      </Text>
      {onPickTask ? (
        <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
      ) : null}
    </Pressable>
  );
}

/** The lineup folded to one line on a page about something else, with every slot a tap away. */
export function LineupStrip({
  actions,
  index,
  onChat,
  onPickTask,
}: {
  actions: GraphActions;
  index: GraphIndex;
  onChat: (task: Task) => void;
  /** Where an empty slot leads. Without it the tasks to add are already on this screen. */
  onPickTask?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const epoch = useDeadlineEpoch(index);
  const { members, roster } = actions.lineup;
  const urgent = members.filter(({ key }) => {
    const task = key.startsWith("node:") ? index.tasks.get(key.slice(5)) : undefined;
    const kind = task && deadlineKind(task, epoch);
    return kind === "overdue" || kind === "due_soon";
  }).length;
  return (
    <View className="overflow-hidden rounded-2xl border border-border bg-card">
      <View className="flex-row items-center pr-1">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Lineup`}
          accessibilityState={{ expanded }}
          className="min-h-[44px] min-w-0 flex-1 flex-row items-center gap-1.5 pl-3.5 active:opacity-60"
          onPress={() => setExpanded(!expanded)}
        >
          <Text className="text-sm font-t3-bold text-foreground">{gt`Lineup`}</Text>
          <SymbolView
            name={expanded ? "chevron.down" : "chevron.right"}
            size={11}
            tintColorClassName="accent-foreground-muted"
          />
          {!expanded && urgent ? (
            <Text className="rounded-full bg-adaptive-rose-600-400/15 px-2 py-0.5 text-[11px] font-t3-medium text-adaptive-rose-600-400">
              {gt`${{ count: urgent }} due`}
            </Text>
          ) : null}
        </Pressable>
        <LineupControls actions={actions} />
      </View>
      {expanded ? (
        <View className="border-t border-border">
          {members.map((member, at) => (
            <LineupSlot
              key={member.key}
              member={member}
              at={at}
              actions={actions}
              index={index}
              epoch={epoch}
              onChat={onChat}
            />
          ))}
          {Array.from({ length: roster.emptySlots }, (_, slot) => (
            <EmptySlot
              key={"empty-" + slot}
              at={members.length + slot}
              readOnly={actions.readOnly}
              onPickTask={onPickTask}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

type Row =
  | {
      readonly kind: "section";
      readonly key: string;
      readonly band: TaskBand;
      readonly count: number;
    }
  | {
      readonly kind: "tier";
      readonly key: string;
      readonly priority: string;
      readonly count: number;
    }
  | {
      readonly kind: "matches";
      readonly key: string;
      readonly group: "direct" | "content";
      readonly count: number;
    }
  | {
      readonly kind: "card";
      readonly key: string;
      readonly band: TaskBand;
      readonly card: Card;
      readonly hit?: SearchHit;
    };

// The phone reads top down from what can move now. History closes the list instead of opening it.
const bandOrder: readonly TaskBand[] = ["frontier", "blocked", "parked", "completed"];

export function TaskGraphTimeline({
  data,
  index,
  actions,
  filter,
  onFilter,
  onIntake,
  onRefresh,
  refreshing,
  searchState,
}: {
  /** Chat and ledger hits for the search query. Without it the search covers task fields only. */
  searchState?: GraphSearchState | undefined;
  data: FactoryGraphResponse;
  index: GraphIndex;
  actions: GraphActions;
  filter: FlowFilter;
  onFilter: (filter: FlowFilter) => void;
  onIntake: () => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const clusterColor = useClusterColor();
  const search = useRef<TextInputInstance>(null);
  const focused = useIsFocused();
  useHardwareKeyboardCommand(focused ? ["graphSearch", "focusSearch"] : [], () =>
    search.current?.focus(),
  );
  const epoch = useDeadlineEpoch(index);
  // Ranking only asks roughly how recent a task is, so it reads the clock when the query changes.
  const [asked, setAsked] = useState(() => ({ query: filter.query, at: Date.now() }));
  if (asked.query !== filter.query) setAsked(() => ({ query: filter.query, at: Date.now() }));
  const flow = buildFlow(
    data,
    index,
    filter,
    epoch,
    searchMatchesFor(searchState?.matches, searchState?.query, filter.query),
    asked.at,
  );
  const [closed, setClosed] = useState<Readonly<Partial<Record<TaskBand, boolean>>>>({
    blocked: true,
    parked: true,
    completed: true,
  });
  const chat = useTaskChat(actions);
  const { environmentId, readOnly, lineup } = actions;
  const scope = filter.domainScope;
  const factory = scope === "factory";
  const query = filter.query ?? "";
  const searching = query.trim().length > 0;
  const slice = sliceOf(filter);
  // A search, a deadline or a slice is a hunt for specific tasks, so nothing stays folded away.
  const hunting = searching || !!filter.deadline || !!slice;
  const other: TaskDomain = factory ? "personal" : "factory";
  const selectedCluster = filter.cluster?.trim().toLowerCase();
  const clusters =
    filter.cluster && !flow.clusters.some(({ name }) => name.toLowerCase() === selectedCluster)
      ? [{ name: filter.cluster, count: 0 }, ...flow.clusters]
      : flow.clusters;
  const filtered =
    searching ||
    filter.coreOnly ||
    filter.allOwners ||
    !filter.includeParked ||
    !!filter.deadline ||
    !!slice ||
    (factory && !!filter.cluster);
  const label = gt`Search tasks…`;

  const toggleLineup = (node: Task) => {
    if (readOnly) return;
    const state = lineupState(node, lineup.roster);
    const key = taskRosterKey(node.id);
    if (state === "in") return lineup.remove(key);
    if (state !== "add") return;
    lineup.add(key);
    // A parked task cannot run, so joining the lineup also brings it back.
    if (taskBand(node) === "parked")
      void actions.submit({ ...graphSubject(data.environmentId, node), action: "unpark" });
  };
  const handlers: CardHandlers = {
    environmentId,
    pick: actions.pick,
    chat: (task) => void chat(task),
    toggleLineup,
    open: (ref) => actions.open(ref),
    wake: (task) => void actions.submit({ environmentId, action: "wake_task", taskId: task.id }),
  };

  const rows: Row[] = [];
  // A search lists its matches by relevance, so a finished or low-priority task can lead.
  const results = searching ? flow.searchResults : undefined;
  for (const group of results ? (["direct", "content"] as const) : []) {
    const hits = results![group];
    if (!hits.length) continue;
    rows.push({ kind: "matches", key: "matches-" + group, group, count: hits.length });
    for (const hit of hits)
      rows.push({ kind: "card", key: hit.card.task.id, band: hit.band, card: hit.card, hit });
  }
  for (const band of results ? [] : bandOrder) {
    const section = flow.sections.find((candidate) => candidate.band === band);
    if (!section) continue;
    rows.push({ kind: "section", key: "section-" + band, band, count: section.count });
    if (closed[band] && !hunting) continue;
    // Finished work lists newest first.
    const lines = band === "completed" ? [...section.rows].reverse() : section.rows;
    for (const line of lines) {
      if (line.priority)
        rows.push({
          kind: "tier",
          key: "tier-" + line.priority,
          priority: line.priority,
          count: line.cards.length,
        });
      for (const card of band === "completed" ? [...line.cards].reverse() : line.cards)
        rows.push({ kind: "card", key: card.task.id, band, card });
    }
  }

  const busy = actions.disabled && !readOnly;
  const extra = {
    closed,
    roster: lineup.roster,
    settings: lineup.settings,
    readOnly,
    busy,
    searching,
    filter,
    searchState,
  };
  const sectionNames: Record<TaskBand, string> = {
    frontier: gt({ context: "task graph section: work that can run now" })`Now`,
    // Fork-specific Factory copy stays in English.
    blocked: "Waiting on dependencies",
    parked: bandLabel("parked", m),
    completed: bandLabel("completed", m),
  };

  const header = (
    <View className="pb-1">
      {factory ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="items-center gap-1.5 px-3"
        >
          <FilterPill
            label="All"
            count={flow.sliceTotal}
            active={!slice}
            onPress={() => onFilter({ ...filter, slice: null })}
          />
          {factorySlices.map((name) => {
            const count = flow.sliceCounts[name];
            const active = slice === name;
            return (
              <FilterPill
                key={name}
                // Amber only while something waits, so a calm Factory keeps a calm row.
                tone={name === "needs_you" && (count > 0 || active) ? "soon" : "neutral"}
                label={sliceName[name]}
                count={count}
                active={active}
                onPress={() => onFilter({ ...filter, slice: active ? null : name })}
              />
            );
          })}
        </ScrollView>
      ) : null}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="items-center gap-1.5 px-3"
      >
        {(["overdue", "due_soon"] as const).map((kind) => {
          const active = filter.deadline === kind;
          const count = flow.deadlineCounts[kind];
          if (!count && !active) return null;
          return (
            <FilterPill
              key={kind}
              tone={kind === "overdue" ? "overdue" : "soon"}
              icon="clock"
              label={kind === "overdue" ? gt`Overdue` : gt`Due 24h`}
              count={count}
              active={active}
              onPress={() => onFilter({ ...filter, deadline: active ? null : kind })}
            />
          );
        })}
        {factory ? (
          <FilterPill
            label={gt`All clusters`}
            count={flow.counts.factory}
            active={!selectedCluster}
            onPress={() => onFilter({ ...filter, cluster: null })}
          />
        ) : null}
        {clusters.map(({ name, count }) => {
          const active = name.toLowerCase() === selectedCluster;
          const display = name.toLowerCase() === pipelineCluster.toLowerCase() ? gt`Factory` : name;
          return (
            <FilterPill
              key={name.toLowerCase()}
              dot={clusterColor(name)}
              label={display}
              count={count}
              accessibilityLabel={gt`Cluster ${{ name: display }}, ${{ count }} tasks`}
              active={active}
              onPress={() => onFilter({ ...filter, cluster: active ? null : name })}
            />
          );
        })}
        <View className="mx-1 h-5 w-px bg-border" />
        <FilterPill
          label={gt`Parked`}
          active={filter.includeParked}
          onPress={() => onFilter({ ...filter, includeParked: !filter.includeParked })}
        />
        <FilterPill
          label={gt`All owners`}
          active={filter.allOwners}
          onPress={() => onFilter({ ...filter, allOwners: !filter.allOwners })}
        />
        <FilterPill
          label={factory ? gt`Core levers only` : gt`Goals only`}
          active={filter.coreOnly}
          onPress={() => onFilter({ ...filter, coreOnly: !filter.coreOnly })}
        />
      </ScrollView>
      {factory && !hunting ? (
        <View className="px-3 pb-2">
          <LineupStrip actions={actions} index={index} onChat={handlers.chat} />
        </View>
      ) : null}
    </View>
  );

  return (
    <View className="flex-1">
      <View className="gap-1.5 px-3 pt-1 pb-1">
        <View className="flex-row items-center gap-2">
          <SearchField
            inputRef={search}
            autoFocus={false}
            accessibilityLabel={label}
            clearAccessibilityLabel={gt`Clear search`}
            placeholder={label}
            value={query}
            onChangeText={(text) => onFilter({ ...filter, query: text })}
          />
          {searching && searchState?.loading ? (
            <View accessibilityLabel={searchLabels.searching} className="shrink-0 px-1">
              <AppActivityIndicator size="small" />
            </View>
          ) : null}
          {data.intakeCount > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Intake (${{ count: data.intakeCount }})`}
              className="min-h-[44px] min-w-[44px] flex-row items-center justify-center gap-1 rounded-full px-2 active:bg-secondary"
              onPress={onIntake}
            >
              <SymbolView
                name="tray.and.arrow.down"
                size={18}
                tintColorClassName="accent-primary"
              />
              <Text className="text-xs font-t3-bold tabular-nums text-primary-text">
                {data.intakeCount}
              </Text>
            </Pressable>
          ) : null}
          {readOnly ? (
            <Text className="shrink-0 text-xs text-foreground-muted">{gt`Read only`}</Text>
          ) : null}
        </View>
      </View>
      <LegendList
        data={rows}
        // Rows redraw only for their item or this: everything a card reads beyond its own task.
        extraData={extra}
        keyExtractor={(row) => row.key}
        estimatedItemSize={132}
        renderScrollComponent={Platform.OS === "ios" ? NativeScrollView : undefined}
        drawDistance={900}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <View className="items-center gap-3 p-5">
            <Text className="text-center text-sm text-foreground-muted">
              {searching && searchState?.loading
                ? searchLabels.searching
                : filtered
                  ? gt`No tasks match these filters.`
                  : factory
                    ? gt`No Factory tasks here yet.`
                    : gt`No Personal goals or tasks here yet.`}
            </Text>
            {filtered ? (
              <Button
                size="compact"
                label={gt`Show all tasks`}
                onPress={() => onFilter({ ...initialGraphFilter, domainScope: scope })}
              />
            ) : null}
            {flow.counts[other] ? (
              <Button
                size="compact"
                label={
                  other === "personal"
                    ? gt`Show Personal (${{ count: flow.counts.personal }})`
                    : gt`Show Factory (${{ count: flow.counts.factory }})`
                }
                onPress={() =>
                  onFilter({
                    ...filter,
                    domainScope: other,
                    cluster: null,
                    deadline: null,
                    slice: null,
                  })
                }
              />
            ) : null}
          </View>
        }
        ListFooterComponent={
          results && searchState?.more ? (
            <View className="items-center p-3">
              <Button size="compact" label={searchLabels.showMore} onPress={searchState.more} />
            </View>
          ) : null
        }
        renderItem={({ item }) => {
          if (item.kind === "matches")
            return (
              <View
                accessibilityRole="header"
                className="mt-1 min-h-[44px] flex-row items-center gap-2 px-4"
              >
                <SymbolView
                  name={item.group === "direct" ? "magnifyingglass" : "bubble.left"}
                  size={15}
                  tintColorClassName={
                    item.group === "direct" ? "accent-primary" : "accent-foreground-muted"
                  }
                />
                <Text className="text-sm font-t3-bold text-foreground">
                  {item.group === "direct" ? searchLabels.bestMatches : searchLabels.matchedInChat}
                </Text>
                <Text className="text-xs tabular-nums text-foreground-muted">{item.count}</Text>
                <View className="h-px min-w-0 flex-1 bg-border" />
              </View>
            );
          if (item.kind === "section") {
            const open = !closed[item.band] || hunting;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                className="mt-1 min-h-[44px] flex-row items-center gap-2 px-4 active:opacity-60"
                onPress={() => setClosed({ ...closed, [item.band]: open })}
              >
                <SymbolView
                  name={
                    item.band === "completed"
                      ? "checkmark.circle"
                      : item.band === "frontier"
                        ? "circle.dashed.inset.filled"
                        : item.band === "blocked"
                          ? "link"
                          : "clock"
                  }
                  size={15}
                  tintColorClassName={
                    item.band === "completed"
                      ? "accent-adaptive-emerald-700-300"
                      : item.band === "frontier"
                        ? "accent-primary"
                        : "accent-foreground-muted"
                  }
                />
                <Text
                  className={cn(
                    "text-sm font-t3-bold text-foreground",
                    item.band === "completed" && "text-adaptive-emerald-700-300",
                    (item.band === "blocked" || item.band === "parked") && "text-foreground-muted",
                  )}
                >
                  {sectionNames[item.band]}
                </Text>
                <Text className="text-xs tabular-nums text-foreground-muted">{item.count}</Text>
                <View className="h-px min-w-0 flex-1 bg-border" />
                <SymbolView
                  name={open ? "chevron.down" : "chevron.right"}
                  size={11}
                  tintColorClassName="accent-foreground-muted"
                />
              </Pressable>
            );
          }
          if (item.kind === "tier")
            return (
              <View className="flex-row items-baseline gap-2 px-4 pt-1 pb-1.5">
                <Text
                  className={cn(
                    "text-xs font-t3-bold tabular-nums",
                    item.priority === "p0"
                      ? "text-adaptive-rose-600-400"
                      : item.priority === "p1"
                        ? "text-adaptive-amber-700-300"
                        : "text-foreground-muted",
                  )}
                >
                  {item.priority.toUpperCase()}
                </Text>
                <Text className="text-xs tabular-nums text-foreground-muted">{item.count}</Text>
              </View>
            );
          return (
            <TaskCard
              card={item.card}
              hit={item.hit}
              band={item.band}
              index={index}
              slot={item.card.eligible ? lineupState(item.card.task, lineup.roster) : null}
              pinned={item.card.eligible && queuePinned(item.card.task, lineup)}
              readOnly={readOnly}
              busy={busy}
              handlers={handlers}
              clusterColor={clusterColor}
            />
          );
        }}
      />
    </View>
  );
}
