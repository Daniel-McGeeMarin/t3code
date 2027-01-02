// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import { useNavigation } from "@react-navigation/native";
import {
  alarmLabel,
  cleanEmergencyTitle,
  findIncidentByRef,
  fleetAllIncidents,
  fleetEmergencies,
  fleetIncidents,
  hasFactoryIncidentFeed,
  incidentAlarmTarget,
  incidentIsCalm,
  incidentRoom,
  incidentStatusLabel,
  orderedTurns,
  latestWorkChat,
  type FleetIncident,
} from "@t3tools/client-runtime/state/factory-board";
import {
  focusCountdown,
  focusPriority,
  focusTime,
  taskPriorityTag,
} from "@t3tools/client-runtime/state/focus";
import { isFactoryIncidentServer } from "@t3tools/client-runtime/state/incident-command";
import {
  watchBottomLine,
  watchClock,
  watchFixStatusLabel,
  watchHealthLabel,
  watchPhaseLabel,
  watchStartedAt,
  watchStatusLabel,
  type CustomerWatchItem,
  type WatchHealth,
} from "@t3tools/client-runtime/state/war-room";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  canDismissIncident,
  type FactoryIncident,
  type FactoryTaskSnapshot,
  type FocusItem,
  type IncidentPhase,
  type UnifiedIncident,
} from "@t3tools/contracts/factory";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { factoryRuns, type FactoryRun, type LocatedRun } from "./factoryRun";
import { FactoryTaskSheet, TurnProgress } from "./FactoryTurns";
import { IncidentFacts, IncidentFix, useIncidentLinks } from "./IncidentParts";
import { TaskMarkdown } from "./TaskMarkdown";
import { TaskPriorityPill } from "./TaskPriorityPill";
import { useFactoryAction } from "./useFactoryAction";
import { incidentCanRing, useIncidentActions } from "./useIncidentActions";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { useThreadDecision } from "./useThreadDecision";
import { useVisibleSecondClock } from "./use-visible-second-clock";

/** One line of a room's list. `node` mounts only near the screen, so a long room opens at once. */
export interface RoomRow {
  readonly key: string;
  /** Rows that measure alike share a type, which the list sizes together. */
  readonly type: string;
  /** Space above the row. Rows of one card or one connected line touch. */
  readonly gap?: "none" | "row" | "section";
  readonly node: ReactNode;
}

const rowGap = { none: "px-4", row: "px-4 pt-2.5", section: "px-4 pt-5" };

/** The body every room shares. It scrolls to `revealKey` once, when that row first appears. */
export function RoomList({
  rows,
  revealKey,
}: {
  rows: readonly RoomRow[];
  revealKey?: string | undefined;
}) {
  const insets = useSafeAreaInsets();
  const list = useRef<LegendListRef>(null);
  const revealIndex = revealKey ? rows.findIndex(({ key }) => key === revealKey) : -1;
  const [opened] = useState({ index: revealIndex, key: revealKey });
  const revealed = useRef(opened.index >= 0 ? opened.key : undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scrolls the native list to the row a link asked for, once that row is listed.
  useEffect(() => {
    if (revealIndex < 0 || revealed.current === revealKey) return;
    revealed.current = revealKey;
    void list.current?.scrollToIndex({ index: revealIndex, animated: false, viewOffset: 12 });
  }, [revealIndex, revealKey]);
  return (
    <LegendList
      ref={list}
      renderScrollComponent={NativeScrollView}
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      data={rows}
      estimatedItemSize={88}
      getItemType={({ type }) => type}
      {...(opened.index > 0
        ? { initialScrollIndex: { index: opened.index, viewOffset: 12 } }
        : undefined)}
      keyExtractor={({ key }) => key}
      keyboardShouldPersistTaps="handled"
      renderItem={({ item }) => <View className={rowGap[item.gap ?? "row"]}>{item.node}</View>}
    />
  );
}

/** A running outage clock. Only a live fire mounts one, and only it ticks. */
function OutageClock({ since, className }: { since: string; className?: string }) {
  const m = useMessages();
  const now = useVisibleSecondClock(true);
  const start = Date.parse(since);
  return Number.isFinite(start) ? (
    <Text className={cn("tabular-nums", className)}>{watchClock(now - start, m)}</Text>
  ) : null;
}

const phaseSymbols: Record<IncidentPhase, AppSymbolName> = {
  active_fire: "flame",
  on_guard: "eye",
  mitigated: "checkmark.circle",
  closed: "archivebox",
};
const phaseText: Record<IncidentPhase, string> = {
  active_fire: "text-danger-foreground",
  on_guard: "text-adaptive-sky-600-400",
  mitigated: "text-adaptive-emerald-700-300",
  closed: "text-foreground-muted",
};
const phaseTint: Record<IncidentPhase, string> = {
  active_fire: "accent-danger-foreground",
  on_guard: "accent-adaptive-sky-600-400",
  mitigated: "accent-adaptive-emerald-700-300",
  closed: "accent-foreground-muted",
};

export function WarRoomGroupLabel({ phase, count }: { phase: IncidentPhase; count: number }) {
  const m = useMessages();
  return (
    <View className="flex-row items-center gap-1.5">
      <SymbolView name={phaseSymbols[phase]} size={12} tintColorClassName={phaseTint[phase]} />
      <Text
        accessibilityRole="header"
        className={cn("shrink text-[11px] font-t3-bold uppercase", phaseText[phase])}
      >
        {watchPhaseLabel(phase, m)}
      </Text>
      <Text className="text-[11px] text-foreground-muted" style={{ fontVariant: ["tabular-nums"] }}>
        {count}
      </Text>
    </View>
  );
}

/** Only a pending decision is loud. Every other status is a tinted pill. */
export function WarRoomStatusPill({ item }: { item: CustomerWatchItem }) {
  const m = useMessages();
  const urgent = item.verdict === "needs_human";
  return (
    <Text
      className={cn(
        "overflow-hidden rounded-full px-1.5 text-[11px] font-t3-bold uppercase",
        urgent
          ? "bg-danger-foreground text-screen"
          : item.phase === "active_fire"
            ? "bg-danger-foreground/15 text-danger-foreground"
            : item.phase === "on_guard"
              ? "bg-adaptive-sky-500-a25-400-a25 text-adaptive-sky-600-400"
              : item.phase === "mitigated"
                ? "bg-adaptive-emerald-700-300/15 text-adaptive-emerald-700-300"
                : "bg-secondary text-foreground-muted",
      )}
    >
      {watchStatusLabel(item, m)}
    </Text>
  );
}

export function WarRoomHealthPill({ health }: { health: WatchHealth }) {
  const gt = useGT();
  const m = useMessages();
  const blind = health.total > 0 && health.degraded.length >= health.total;
  const names = health.degraded.map((name) => name.replaceAll("_", " ")).join(", ");
  return (
    <View
      accessible
      accessibilityLabel={gt`Incident status is still live. Degraded: ${{ names }}`}
      className={cn(
        "flex-row items-center gap-1 self-start rounded-full px-1.5",
        blind ? "bg-danger-foreground/15" : "bg-warning",
      )}
    >
      <SymbolView
        name="exclamationmark.triangle"
        size={11}
        tintColorClassName={blind ? "accent-danger-foreground" : "accent-warning-foreground"}
      />
      <Text
        className={cn(
          "text-[11px] font-t3-medium",
          blind ? "text-danger-foreground" : "text-warning-foreground",
        )}
        style={{ fontVariant: ["tabular-nums"] }}
      >
        {watchHealthLabel(health, m)}
      </Text>
    </View>
  );
}

function Fact({
  symbol,
  label,
  children,
}: {
  symbol: AppSymbolName;
  label: string;
  children: ReactNode;
}) {
  return (
    <View accessible accessibilityLabel={label} className="flex-row items-start gap-2">
      <View className="pt-0.5">
        <SymbolView name={symbol} size={13} tintColorClassName="accent-foreground-muted" />
      </View>
      <View className="min-w-0 flex-1">{children}</View>
    </View>
  );
}

function ReasonForm({
  label,
  confirmLabel,
  decision,
}: {
  label: string;
  confirmLabel: string;
  decision: ReturnType<typeof useThreadDecision>;
}) {
  const gt = useGT();
  return (
    <View className="gap-2">
      <AppTextInput
        className="max-h-24 min-h-[44px] rounded-xl border border-border px-3 py-2 text-sm text-foreground"
        multiline
        accessibilityLabel={label}
        editable={!decision.disabled}
        placeholder={label}
        value={decision.reason}
        onChangeText={decision.setReason}
      />
      <View className="flex-row gap-2">
        <View className="min-w-0 flex-1">
          <Button
            label={gt`Cancel`}
            tone="text"
            size="compact"
            fullWidth
            disabled={decision.state === "saving"}
            onPress={decision.cancel}
          />
        </View>
        <View className="min-w-0 flex-1">
          <Button
            label={confirmLabel}
            tone="primary"
            size="compact"
            fullWidth
            disabled={decision.disabled || !decision.reason.trim()}
            onPress={() => void decision.confirm()}
          />
        </View>
      </View>
    </View>
  );
}

/** The request pinned to the top of a card: the question, then one tap per answer. */
function DecisionCard({ item, onOpenChat }: { item: FocusItem; onOpenChat: () => void }) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(item.environmentId, AuthOrchestrationOperateScope);
  const answer = useAtomCommand(focusEnvironment.answer, { reportFailure: false });
  const decision = useThreadDecision(item, canOperate, (input) =>
    answer({ environmentId: item.environmentId, input }),
  );
  // A raised hand carries a reason and no choices. Its answer is a conversation.
  const alert = item.kind === "needs_human" || !item.options.length;
  const recommended = item.options.find((option) => option.recommended);
  const detail = alert ? item.recommendation || item.title : item.recommendation;
  if (decision.state === "saved")
    return (
      <Text accessibilityLiveRegion="polite" className="text-xs text-foreground-muted">
        {gt`Answer sent. The responder is continuing.`}
      </Text>
    );
  return (
    <View
      accessibilityLabel={gt`Decision needed`}
      className="gap-2 rounded-xl border border-danger-foreground/45 bg-danger-foreground/10 p-2.5"
    >
      {alert ? null : <Text className="text-sm font-t3-bold text-foreground">{item.title}</Text>}
      {detail && detail !== recommended?.label ? (
        <Text className="text-[13px] leading-[18px] text-foreground">{detail}</Text>
      ) : null}
      {item.consequenceOfDelay && !alert ? (
        <Text className="text-xs leading-[17px] text-foreground-muted">
          <Text className="font-t3-bold text-foreground">If this waits </Text>
          {item.consequenceOfDelay}
        </Text>
      ) : null}
      {alert ? (
        <Button
          label="Answer in chat"
          icon="bubble.left"
          tone="primary"
          size="compact"
          onPress={onOpenChat}
        />
      ) : decision.choice ? (
        <ReasonForm
          label={gt`Reason for choosing ${{ choice: decision.choice.label }}`}
          confirmLabel={gt`Confirm`}
          decision={decision}
        />
      ) : (
        <View className="gap-1.5">
          {item.options.map((option, index) => (
            <Pressable
              key={option.id}
              accessibilityRole="button"
              accessibilityLabel={
                option.recommended
                  ? gt`Option ${{ number: index + 1 }}: ${{ label: option.label }} (recommended)`
                  : gt`Option ${{ number: index + 1 }}: ${{ label: option.label }}`
              }
              accessibilityState={{ disabled: decision.disabled }}
              disabled={decision.disabled}
              className={cn(
                "min-h-[44px] flex-row items-center gap-2 rounded-xl px-3 py-2 active:opacity-70 disabled:opacity-50",
                option.recommended ? "bg-primary" : "border border-border bg-card",
              )}
              onPress={() => void decision.choose(option)}
            >
              <Text
                className={cn(
                  "text-sm font-t3-bold",
                  option.recommended ? "text-primary-foreground" : "text-foreground-muted",
                )}
                style={{ fontVariant: ["tabular-nums"] }}
              >
                {index + 1}
              </Text>
              <Text
                className={cn(
                  "min-w-0 flex-1 text-sm font-t3-medium",
                  option.recommended ? "text-primary-foreground" : "text-foreground",
                )}
              >
                {option.label}
              </Text>
              {option.recommended ? (
                <Text className="text-[11px] font-t3-bold uppercase text-primary-foreground">
                  {gt`Pick`}
                </Text>
              ) : null}
            </Pressable>
          ))}
        </View>
      )}
      {!canOperate && !alert ? (
        <Text className="text-xs text-foreground-muted">{gt`You have read-only access`}</Text>
      ) : null}
      {decision.error ? (
        <Text accessibilityLiveRegion="polite" className="text-xs text-danger-foreground">
          {decision.error}
        </Text>
      ) : null}
    </View>
  );
}

function UndoControl({ item }: { item: FocusItem }) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(item.environmentId, AuthOrchestrationOperateScope);
  const answer = useAtomCommand(focusEnvironment.answer, { reportFailure: false });
  const decision = useThreadDecision(item, canOperate, (input) =>
    answer({ environmentId: item.environmentId, input }),
  );
  const option = item.options[0];
  if (!option) return null;
  if (decision.state === "saved")
    return (
      <Text accessibilityLiveRegion="polite" className="text-xs text-foreground-muted">
        {gt`Undo sent`}
      </Text>
    );
  return (
    <View className="gap-2">
      {decision.choice ? (
        <ReasonForm
          label={gt`Why is it safe to undo ${{ change: item.title }}?`}
          confirmLabel={gt`Confirm undo`}
          decision={decision}
        />
      ) : (
        <Button
          label={gt`Undo`}
          accessibilityLabel={gt`Undo ${{ change: item.title }}`}
          icon="arrow.uturn.backward"
          size="compact"
          disabled={decision.disabled}
          onPress={() => void decision.choose(option)}
        />
      )}
      {decision.error ? (
        <Text accessibilityLiveRegion="polite" className="text-xs text-danger-foreground">
          {decision.error}
        </Text>
      ) : null}
    </View>
  );
}

type Lever = CustomerWatchItem["incident"]["mitigations"][number];
const leverHolding = ({ status }: Lever) => status === "applied" || status === "verified";
const leverStatus: Record<Lever["status"], string> = {
  intent: "Applying",
  applied: "Applied",
  verified: "Verified",
  unknown: "Undo pending",
  reverted: "Reverted",
  expired: "Expired",
  failed: "Failed",
};

/** Every change made to hold this outage, each with its own state, expiry and Undo. */
function Levers({ item, now }: { item: CustomerWatchItem; now: string }) {
  const gt = useGT();
  const m = useMessages();
  const open = item.phase !== "closed";
  // Levers still holding lead. What was tried and let go follows, dimmed.
  const levers = [...item.incident.mitigations].sort(
    (a, b) => Number(leverHolding(b)) - Number(leverHolding(a)),
  );
  return (
    <View className="gap-2.5">
      {levers.map((lever) => {
        const holding = open && leverHolding(lever);
        const expiry = holding ? focusCountdown(lever.expiresAt, now, m) : null;
        const undo = item.undos.find(({ id }) => id === "mitigation:" + lever.id);
        return (
          <View key={lever.id} className="gap-1.5">
            <Text
              className={cn("text-[13px]", holding ? "text-foreground" : "text-foreground-muted")}
            >
              {lever.summary}
            </Text>
            <View className="flex-row flex-wrap items-center gap-1.5">
              <Text
                className={cn(
                  pill,
                  holding
                    ? emeraldPill
                    : open && lever.status === "failed"
                      ? "bg-danger-foreground/15 text-danger-foreground"
                      : quietPill,
                )}
              >
                {holding || open ? leverStatus[lever.status] : gt`No longer active`}
              </Text>
              {expiry ? (
                <Text
                  className={cn(
                    "text-xs tabular-nums",
                    expiry.late ? "text-danger-foreground" : "text-foreground-muted",
                  )}
                >
                  {expiry.late ? gt`Expiry passed` : gt`Expires ${{ duration: expiry.text }}`}
                </Text>
              ) : holding ? (
                <Text className="text-xs text-foreground-muted">{gt`No expiry set`}</Text>
              ) : null}
            </View>
            {undo ? <UndoControl key={undo.revision} item={undo} /> : null}
          </View>
        );
      })}
    </View>
  );
}

function Kpi({ label, value }: { label: string; value: number }) {
  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${value}`}
      className="min-w-0 flex-1 gap-0.5 rounded-xl bg-secondary px-3 py-2"
    >
      <Text numberOfLines={1} className="text-[11px] text-foreground-muted">
        {label}
      </Text>
      <Text className="text-[17px] font-t3-bold tabular-nums text-foreground">
        {value.toLocaleString("en-US")}
      </Text>
    </View>
  );
}

function MergedIncidents({ item }: { item: CustomerWatchItem }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const merged = item.incident.mergedIncidents ?? [];
  if (!merged.length) return null;
  const count = merged.length;
  return (
    <View className="gap-1">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        hitSlop={12}
        className="self-start rounded-full bg-secondary px-2 py-0.5 active:opacity-70"
        onPress={() => setOpen(!open)}
      >
        <Text className="text-[11px] font-t3-medium text-foreground-muted">
          {count === 1 ? gt`+1 merged incident` : gt`+${{ count }} merged incidents`}
        </Text>
      </Pressable>
      {open
        ? merged.map((child) => (
            <Text key={child.generation} className="text-xs text-foreground-muted">
              {cleanEmergencyTitle(child.title)}
              {" · "}
              {focusTime(child.startedAt, true)}
            </Text>
          ))
        : null}
    </View>
  );
}

/**
 * One incident, in the order a reader needs it: whether it needs them, who
 * was affected and for how long, what is holding it, and what fixes it.
 */
export function WarRoomCard({
  item,
  now,
  onOpen,
}: {
  item: CustomerWatchItem;
  now: string;
  onOpen: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const actions = useIncidentActions();
  const [confirmDismiss, setConfirmDismiss] = useState(false);
  const { incident, verdict, phase, stale, thread, decision } = item;
  const environmentId = actions.environmentFor(item);
  const canStart = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperate = useEnvironmentScope(item.environmentId, AuthOrchestrationOperateScope);
  const canSilence = useEnvironmentScope(
    actions.silenceEnvironmentFor(item),
    AuthOrchestrationOperateScope,
  );
  const urgent = verdict === "needs_human";
  const canChat = !!thread || (canStart && !stale);
  const canDismiss = canOperate && !stale && canDismissIncident(incident);
  const chat = () => (thread ? onOpen(thread) : void actions.start(item, onOpen));
  const line = watchBottomLine(item, now, m);
  const patch = incident.hotpatch;
  const expiry = patch?.active ? focusCountdown(patch.expiresAt ?? null, now, m) : null;
  const fix = incident.fix;
  const fixNodeId = patch?.wave2TodoId;
  const customers = incident.bottomLine?.customers.length || (incident.customerName ? 1 : 0);
  const jobs = incident.bottomLine?.affectedJobs ?? null;
  const merged = incident.mergedIncidents?.length ?? 0;
  const failure = actions.failure?.generation === incident.generation ? actions.failure : null;
  const failureTitle =
    failure?.action === "dismiss_incident"
      ? gt`Couldn’t dismiss incident`
      : failure?.action === "silence_incident"
        ? "Couldn’t silence the alarm"
        : gt`Couldn’t open incident chat`;
  return (
    <View
      className={cn(
        "gap-2.5 rounded-2xl border bg-card p-3",
        urgent ? "border-danger-foreground/55" : "border-border",
        stale && "opacity-75",
      )}
    >
      <View className="gap-1">
        <View className="flex-row flex-wrap items-center gap-2">
          <WarRoomStatusPill item={item} />
          {stale ? (
            <Text className="text-[11px] text-foreground-muted">{gt`Last known`}</Text>
          ) : null}
          <Text
            className="ml-auto text-[11px] text-foreground-muted"
            style={{ fontVariant: ["tabular-nums"] }}
          >
            {focusTime(incident.closedAt ?? incident.updatedAt ?? incident.startedAt, true)}
          </Text>
        </View>
        <Text className="text-sm font-t3-bold text-foreground">
          {cleanEmergencyTitle(incident.title)}
        </Text>
      </View>
      {customers || jobs !== null || merged ? (
        <View className="flex-row gap-2">
          {customers ? <Kpi label="Customers" value={customers} /> : null}
          {jobs !== null ? <Kpi label="Affected jobs" value={jobs} /> : null}
          {merged ? <Kpi label="Merged" value={merged} /> : null}
        </View>
      ) : null}
      {incident.decision ? (
        <View className="gap-2 rounded-xl border border-danger-foreground/45 bg-danger-foreground/10 p-2.5">
          <Text className="text-[13px] leading-[18px] text-foreground">
            {[
              incident.decision.note,
              ...incident.decision.options.map((option, index) => `${index + 1}. ${option}`),
            ].join("\n")}
          </Text>
          {decision || !canChat ? null : (
            <Button
              label="Answer in chat"
              icon="bubble.left"
              tone="primary"
              size="compact"
              disabled={!!actions.busy}
              onPress={chat}
            />
          )}
        </View>
      ) : null}
      {decision ? (
        <DecisionCard key={decision.revision} item={decision} onOpenChat={chat} />
      ) : urgent && !incident.decision ? (
        <Text className="rounded-xl border border-danger-foreground/45 bg-danger-foreground/10 p-2.5 text-[13px] leading-[18px] text-foreground">
          {gt`Confirm whether the impact is ongoing, then continue the mitigation or request a change in chat.`}
        </Text>
      ) : null}
      <View className="gap-1.5">
        <Fact symbol="person.2" label={gt`Affected`}>
          <Text className="text-[13px] text-foreground">
            <Text className="font-t3-medium">{line.who}</Text>
            {line.jobs ? " · " + line.jobs : null}
          </Text>
        </Fact>
        <Fact symbol="timer" label={gt`Outage`}>
          <Text className="text-[13px] text-foreground" style={{ fontVariant: ["tabular-nums"] }}>
            {line.window}
            {line.ongoing ? (
              <>
                {" · "}
                <OutageClock
                  since={watchStartedAt(incident)}
                  className="text-[13px] font-t3-bold text-danger-foreground"
                />
              </>
            ) : line.duration ? (
              <Text className="font-t3-bold">{" · " + line.duration}</Text>
            ) : null}
          </Text>
        </Fact>
        <Fact symbol="checkmark.shield" label={gt`Containment`}>
          {incident.mitigations.length ? (
            <Levers item={item} now={now} />
          ) : patch ? (
            <Text
              className={cn(
                "text-[13px]",
                patch.active ? "text-foreground" : "text-foreground-muted",
              )}
            >
              {patch.summary}
              {" · "}
              <Text
                className={cn(
                  "tabular-nums",
                  expiry?.late ? "text-danger-foreground" : "text-foreground-muted",
                )}
              >
                {!patch.active
                  ? gt`No longer active`
                  : !expiry
                    ? gt`No expiry set`
                    : expiry.late
                      ? gt`Expiry passed`
                      : gt`Expires ${{ duration: expiry.text }}`}
              </Text>
            </Text>
          ) : (
            <Text className="text-[13px] text-foreground-muted">{gt`No containment in place`}</Text>
          )}
        </Fact>
        <Fact symbol="magnifyingglass" label={gt`Root cause`}>
          <View className="gap-1.5">
            <Text
              className={cn(
                "text-[13px]",
                incident.rootCause ? "text-foreground" : "text-foreground-muted",
              )}
            >
              {incident.rootCause ??
                (phase === "active_fire" ? gt`Investigating` : gt`Not recorded yet`)}
            </Text>
            {fix ? (
              <Pressable
                accessibilityRole={fix.url ? "link" : "text"}
                disabled={!fix.url}
                hitSlop={10}
                className="flex-row items-center gap-1.5 self-start active:opacity-70"
                onPress={() => (fix.url ? void tryOpenWebLink(fix.url, "pull-request") : undefined)}
              >
                <SymbolView
                  name="arrow.triangle.branch"
                  size={12}
                  tintColorClassName="accent-foreground"
                />
                <Text
                  className={cn(
                    "text-[13px] font-t3-medium text-foreground",
                    fix.url && "underline",
                  )}
                >
                  {fix.label}
                </Text>
                {fix.status ? (
                  <Text className="overflow-hidden rounded-full bg-adaptive-emerald-700-300/15 px-1.5 text-[11px] font-t3-medium text-adaptive-emerald-700-300">
                    {watchFixStatusLabel(fix.status, m)}
                  </Text>
                ) : null}
              </Pressable>
            ) : null}
            <MergedIncidents item={item} />
          </View>
        </Fact>
      </View>
      {incident.impact ? <TaskMarkdown text={incident.impact} /> : null}
      {failure ? (
        <Text accessibilityLiveRegion="polite" className="text-xs text-danger-foreground">
          {failure.detail ? `${failureTitle}. ${failure.detail}` : failureTitle}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        <Button
          label={gt`Open chat`}
          icon="bubble.left"
          size="compact"
          loading={actions.busy === "incident_chat"}
          disabled={!!actions.busy || !canChat}
          onPress={chat}
        />
        {actions.isSilenced(item) ? (
          <View
            accessible
            accessibilityLiveRegion="polite"
            className="min-h-[44px] flex-row items-center gap-1.5 px-2"
          >
            <SymbolView
              name="checkmark"
              size={13}
              tintColorClassName="accent-adaptive-emerald-700-300"
            />
            <Text className="text-[13px] font-t3-medium text-foreground-muted">Alarm silenced</Text>
          </View>
        ) : canSilence && incidentCanRing(item) ? (
          <Button
            label="Silence alarm"
            size="compact"
            loading={actions.busy === "silence_incident"}
            disabled={!!actions.busy}
            onPress={() => void actions.silence(item)}
          />
        ) : null}
        {fixNodeId ? (
          <Button
            label={gt`Open fix in Factory`}
            size="compact"
            tone="text"
            onPress={() =>
              navigation.navigate("TaskGraph", { environmentId, nodeId: fixNodeId, explicit: true })
            }
          />
        ) : null}
        {canDismiss ? (
          confirmDismiss ? (
            <>
              <Button
                label={gt`Cancel`}
                size="compact"
                tone="text"
                disabled={!!actions.busy}
                onPress={() => setConfirmDismiss(false)}
              />
              <Button
                label={gt`Confirm false alarm`}
                tone="primary"
                size="compact"
                disabled={!!actions.busy}
                onPress={() => {
                  setConfirmDismiss(false);
                  void actions.dismiss(item);
                }}
              />
            </>
          ) : (
            <Button
              label={gt`Dismiss (false alarm)`}
              size="compact"
              tone="text"
              disabled={!!actions.busy}
              loading={actions.busy === "dismiss_incident"}
              onPress={() => setConfirmDismiss(true)}
            />
          )
        ) : null}
      </View>
    </View>
  );
}

/** A watched or mitigated incident in the thread list: three quiet lines, one tap for the card. */
export function WarRoomRow({
  item,
  now,
  onPress,
}: {
  item: CustomerWatchItem;
  now: string;
  /** What a tap does inside the War Room. Elsewhere it opens the War Room on this incident. */
  onPress?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { incident, phase, stale } = item;
  const title = cleanEmergencyTitle(incident.title);
  const line = watchBottomLine(item, now, m);
  const patch = incident.hotpatch;
  const expiry = patch?.active ? focusCountdown(patch.expiresAt ?? null, now, m) : null;
  const fix = incident.fix;
  const detail =
    phase === "mitigated" && fix
      ? fix.status
        ? fix.label + " · " + watchFixStatusLabel(fix.status, m)
        : fix.label
      : patch?.active
        ? expiry && !expiry.late
          ? gt`${{ summary: patch.summary }} · expires ${{ duration: expiry.text }}`
          : patch.summary
        : (incident.rootCause ?? gt`Root cause not recorded yet`);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`${{ title }} · ${{ status: watchStatusLabel(item, m) }}`}
      className={cn(
        "min-h-[44px] justify-center gap-0.5 rounded-lg px-2 py-1.5 active:bg-secondary",
        stale && "opacity-75",
      )}
      onPress={
        onPress ?? (() => navigation.navigate("CustomerWatch", { incident: incident.generation }))
      }
    >
      <View className="flex-row items-center gap-2">
        <Text className="min-w-0 flex-1 text-sm font-t3-medium text-foreground" numberOfLines={1}>
          {title}
        </Text>
        <WarRoomStatusPill item={item} />
      </View>
      <Text
        className="text-xs text-foreground-muted"
        numberOfLines={1}
        style={{ fontVariant: ["tabular-nums"] }}
      >
        {line.who + " · "}
        {line.ongoing ? (
          <OutageClock since={watchStartedAt(incident)} className="text-xs text-foreground" />
        ) : (
          (line.duration ?? line.window)
        )}
      </Text>
      <Text className="text-xs text-foreground-muted" numberOfLines={1}>
        {detail}
        {stale ? gt` · Last known` : null}
      </Text>
    </Pressable>
  );
}

export type EmergencySection = "pinned" | "monitoring" | "resolved";

const alarmRank = { firing: 0, armed: 1, none: 2, acked: 2, cancelled: 2 };
const stateRank: Partial<Record<FactoryTaskSnapshot["state"], number>> = {
  waiting_human: 0,
  running: 1,
  waiting_release: 2,
  sleeping: 3,
};
const alarmAt = ({ alarmFireAt }: FactoryRun) =>
  (alarmFireAt && Date.parse(alarmFireAt)) || Infinity;
const calmPhase = ({ emergencyPhase }: FactoryRun) =>
  emergencyPhase === "contained" || emergencyPhase === "non_fire";

/** When an emergency last moved: its latest turn, or the moment it left the HUD. */
function emergencySettledAt(task: FactoryRun) {
  const last = orderedTurns(task).findLast((turn) => turn.endedAt ?? turn.startedAt);
  return last?.endedAt ?? last?.startedAt ?? task.emergencyDismissedAt ?? null;
}

/**
 * Every Factory emergency, sorted into where a person finds it: still on the HUD,
 * dismissed from it but not finished, or finished. `hud` is what the HUD shows, so the
 * first section always matches it. The loudest row leads each section.
 */
export function emergencyRoom(hud: readonly LocatedRun[], tasks: Iterable<LocatedRun>) {
  const onHud = new Set(hud.map(({ task }) => task.id));
  const all = new Map<string, LocatedRun>();
  for (const entry of tasks) {
    if (entry.task.isEmergency && entry.task.state !== "trashed") all.set(entry.task.id, entry);
  }
  for (const entry of hud) if (!all.has(entry.task.id)) all.set(entry.task.id, entry);
  const pinned: LocatedRun[] = [];
  const monitoring: LocatedRun[] = [];
  const resolved: LocatedRun[] = [];
  for (const entry of all.values()) {
    const section = onHud.has(entry.task.id)
      ? pinned
      : entry.task.state === "done"
        ? resolved
        : monitoring;
    section.push(entry);
  }
  pinned.sort(
    ({ task: a }, { task: b }) =>
      alarmRank[a.alarmState ?? "none"] - alarmRank[b.alarmState ?? "none"] ||
      Number(calmPhase(a)) - Number(calmPhase(b)) ||
      alarmAt(a) - alarmAt(b),
  );
  monitoring.sort(
    ({ task: a }, { task: b }) =>
      (stateRank[a.state ?? "ready"] ?? 4) - (stateRank[b.state ?? "ready"] ?? 4),
  );
  const settled = (entry: LocatedRun) => Date.parse(emergencySettledAt(entry.task) ?? "") || 0;
  resolved.sort((a, b) => settled(b) - settled(a));
  return { pinned, monitoring, resolved };
}

// The open graph page adds finished emergencies, which the board no longer lists.
const emergencyRoomAtom = Atom.make((get) => {
  const servers = get(focusEnvironment.servers);
  const environmentId = get(defaultGraphEnvironmentAtom);
  const page = environmentId ? get(focusEnvironment.graph({ environmentId })) : null;
  const graph = page ? AsyncResult.getOrElse(page, () => null) : null;
  return {
    room: emergencyRoom(fleetEmergencies(servers), factoryRuns(servers, graph).tasks.values()),
    loading: page?._tag === "Initial",
  };
});

export const pill = "overflow-hidden rounded-full px-2 py-0.5 text-[11px] font-t3-medium";
export const quietPill = "bg-secondary text-foreground-muted";
export const amberPill = "bg-adaptive-amber-700-300/15 text-adaptive-amber-700-300";
export const emeraldPill = "bg-adaptive-emerald-700-300/15 text-adaptive-emerald-700-300";

const alarmTone: Record<FactoryTaskSnapshot["alarmState"], string> = {
  none: "",
  armed: amberPill,
  firing: "bg-danger-foreground text-screen",
  cancelled: quietPill,
  acked: quietPill,
};

/** The alarm in words. Only an armed alarm ticks, and only while its screen shows. */
function EmergencyAlarm({ task }: { task: Pick<FactoryRun, "alarmState" | "alarmFireAt"> }) {
  const state = task.alarmState ?? "none";
  const now = useVisibleSecondClock(state === "armed");
  const label = alarmLabel(task, now);
  return label ? <Text className={cn(pill, "tabular-nums", alarmTone[state])}>{label}</Text> : null;
}

const phaseLook: Record<
  NonNullable<FactoryTaskSnapshot["emergencyPhase"]>,
  readonly [label: string, tone: string]
> = {
  none: ["Active", "bg-danger-foreground/15 text-danger-foreground"],
  active_fire: ["Active", "bg-danger-foreground/15 text-danger-foreground"],
  contained: ["Contained", amberPill],
  non_fire: ["Non-fire", quietPill],
  resolved: ["Resolved", emeraldPill],
};

function EmergencyOutcome({ task }: { task: FactoryRun }) {
  const outcome = task.doneOutcome;
  const words = (outcome === "duplicate_of" ? "duplicate" : (outcome ?? "done")).replaceAll(
    "_",
    " ",
  );
  return (
    <Text
      className={cn(
        pill,
        outcome === "error"
          ? "bg-danger-foreground/15 text-danger-foreground"
          : !outcome || outcome === "merged" || outcome === "completed"
            ? emeraldPill
            : quietPill,
      )}
    >
      {words.charAt(0).toUpperCase() + words.slice(1)}
    </Text>
  );
}

function EmergencyAction({
  icon,
  label,
  accessibilityLabel,
  disabled = false,
  quiet = false,
  onPress,
}: {
  icon: AppSymbolName;
  label: string;
  accessibilityLabel: string;
  disabled?: boolean;
  /** An outline, for the action that takes a row off the HUD. */
  quiet?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      className={cn(
        "min-h-[44px] flex-row items-center justify-center gap-1.5 rounded-full px-3.5 active:opacity-60",
        quiet ? "border border-border" : "bg-secondary",
        disabled && "opacity-45",
      )}
      onPress={onPress}
    >
      <SymbolView
        name={icon}
        size={15}
        tintColorClassName={quiet ? "accent-foreground-muted" : "accent-foreground"}
      />
      <Text
        numberOfLines={1}
        className={cn(
          "text-[13px] font-t3-medium",
          quiet ? "text-foreground-muted" : "text-foreground",
        )}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function cardLook(section: EmergencySection, calm: boolean, ringing: boolean, focused: boolean) {
  return cn(
    "gap-3 rounded-2xl border bg-card p-3.5",
    section !== "pinned"
      ? "border-border"
      : ringing
        ? "border-danger-foreground bg-danger-foreground/10"
        : calm
          ? "border-adaptive-amber-700-300/45"
          : "border-danger-foreground/55",
    focused && "border-2 border-adaptive-sky-600-400",
  );
}

/** Chat, Factory and the HUD pin, the same on every card. */
function CardActions({
  environmentId,
  taskId,
  title,
  section,
  onOpenChat,
  onOpenFactory,
}: {
  environmentId: EnvironmentId;
  taskId: string;
  title: string;
  section: EmergencySection;
  /** Undefined before there is a chat to open. */
  onOpenChat: (() => void) | undefined;
  onOpenFactory: () => void;
}) {
  const { busy, readOnly, submit } = useFactoryAction(environmentId);
  const pinned = section === "pinned";
  return (
    <View className="flex-row flex-wrap gap-2">
      <EmergencyAction
        icon="bubble.left"
        label="Chat"
        accessibilityLabel={`Open chat for ${title}`}
        disabled={!onOpenChat}
        onPress={() => onOpenChat?.()}
      />
      <EmergencyAction
        icon="point.3.connected.trianglepath.dotted"
        label="Factory"
        accessibilityLabel={`Open ${title} in Factory`}
        onPress={onOpenFactory}
      />
      <EmergencyAction
        icon={pinned ? "pin.slash" : "pin"}
        label={pinned ? "Dismiss from HUD" : "Pin to HUD"}
        accessibilityLabel={
          pinned ? `Dismiss ${title} from the Emergency HUD` : `Pin ${title} to the Emergency HUD`
        }
        quiet={pinned}
        disabled={busy || readOnly}
        onPress={() =>
          void submit({
            environmentId,
            action: "dismiss_emergency",
            taskId,
            dismissed: pinned,
          })
        }
      />
    </View>
  );
}

/**
 * One emergency, whichever section holds it: what it is, how loud it is, where its run
 * stands, and the three things a person does about it, each one tap away.
 */
function EmergencyCard({
  entry,
  section,
  focused = false,
}: {
  entry: LocatedRun;
  section: EmergencySection;
  focused?: boolean;
}) {
  const { task, environmentId } = entry;
  const title = cleanEmergencyTitle(task.title);
  const navigation = useNavigation();
  const openChat = useOpenLinkedThread();
  const [sheet, setSheet] = useState(false);
  const history = section === "resolved";
  // The HUD keeps a finished emergency until a person dismisses it, so a pinned card can be done.
  const done = task.state === "done";
  const ringing = task.alarmState === "firing";
  const chat = latestWorkChat(task, environmentId);
  const [phase, phaseTone] = phaseLook[task.emergencyPhase ?? "none"];
  const priority = "priority" in task && typeof task.priority === "string" ? task.priority : "";
  const settledAt = history ? emergencySettledAt(task) : null;
  const question = task.state === "waiting_human" ? task.humanQuestion?.trim() : "";
  return (
    <View className={cardLook(section, calmPhase(task), ringing, focused)}>
      <View className="gap-2">
        <Text
          numberOfLines={3}
          className={cn(
            "text-[15px] leading-5 font-t3-bold",
            history ? "text-foreground-muted" : "text-foreground",
          )}
        >
          {title}
        </Text>
        <View className="flex-row flex-wrap items-center gap-1.5">
          {history ? null : (
            <TaskPriorityPill tag={taskPriorityTag(focusPriority(priority), false)} />
          )}
          {done ? (
            <EmergencyOutcome task={task} />
          ) : (
            <Text className={cn(pill, phaseTone)}>{phase}</Text>
          )}
          <EmergencyAlarm task={task} />
          {settledAt ? (
            <Text className="text-[11px] tabular-nums text-foreground-muted">
              {focusTime(settledAt, true)}
            </Text>
          ) : null}
        </View>
      </View>
      {question ? (
        <Text numberOfLines={2} className="text-[13px] leading-[18px] text-foreground">
          {question}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap items-center gap-x-2">
        <TurnProgress task={task} onPress={() => setSheet(true)} />
        {task.state === "sleeping" && task.sleepUntil ? (
          <Text className="text-xs tabular-nums text-foreground-muted">
            until {focusTime(task.sleepUntil, true)}
          </Text>
        ) : null}
      </View>
      <CardActions
        environmentId={environmentId}
        taskId={task.id}
        title={title}
        section={section}
        onOpenChat={chat ? () => openChat(chat) : undefined}
        onOpenFactory={() =>
          navigation.navigate("TaskGraph", { environmentId, nodeId: task.id, explicit: true })
        }
      />
      {sheet ? (
        <FactoryTaskSheet
          task={task}
          environmentId={environmentId}
          onClose={() => setSheet(false)}
        />
      ) : null}
    </View>
  );
}

const incidentStatusTone: Record<FactoryIncident["status"], string> = {
  stalled: "bg-danger-foreground/15 text-danger-foreground",
  degraded: "bg-danger-foreground/15 text-danger-foreground",
  contained: amberPill,
  recovered: emeraldPill,
};

/** One outage, with every fire Factory folded into it. An absorbed fire has no card of its own. */
function IncidentCard({
  entry,
  section,
  focused = false,
}: {
  entry: FleetIncident;
  section: EmergencySection;
  focused?: boolean;
}) {
  const { environmentId, incident } = entry;
  const { chat, fix, openChat, openFactory, openFix } = useIncidentLinks(entry);
  const { status, recoveredAt } = incident;
  const title = cleanEmergencyTitle(incident.title);
  const history = section === "resolved";
  return (
    <View
      className={cardLook(
        section,
        incidentIsCalm(incident),
        incident.alarmState === "firing",
        focused,
      )}
    >
      <View className="gap-2">
        <Text
          numberOfLines={3}
          className={cn(
            "text-[15px] leading-5 font-t3-bold",
            history ? "text-foreground-muted" : "text-foreground",
          )}
        >
          {title}
        </Text>
        <View className="flex-row flex-wrap items-center gap-1.5">
          <Text className={cn(pill, incidentStatusTone[status])}>
            {incidentStatusLabel(status)}
          </Text>
          <EmergencyAlarm task={incidentAlarmTarget(incident)} />
          {history && recoveredAt ? (
            <Text className="text-[11px] tabular-nums text-foreground-muted">
              {focusTime(recoveredAt, true)}
            </Text>
          ) : null}
        </View>
        <IncidentFacts incident={incident} />
      </View>
      {fix ? <IncidentFix fix={fix} onPress={openFix} /> : null}
      <CardActions
        environmentId={environmentId}
        taskId={incident.id}
        title={title}
        section={section}
        onOpenChat={chat ? openChat : undefined}
        onOpenFactory={openFactory}
      />
    </View>
  );
}

const sectionLook: Record<
  EmergencySection,
  { title: string; note: string; symbol: AppSymbolName; text: string; tint: string }
> = {
  pinned: {
    title: "Pinned to Emergency HUD",
    note: "",
    symbol: "flame",
    text: "text-danger-foreground",
    tint: "accent-danger-foreground",
  },
  monitoring: {
    title: "Ongoing",
    note: "Monitoring, off the HUD",
    symbol: "eye",
    text: "text-adaptive-sky-600-400",
    tint: "accent-adaptive-sky-600-400",
  },
  resolved: {
    title: "Resolved",
    note: "History",
    symbol: "archivebox",
    text: "text-foreground-muted",
    tint: "accent-foreground-muted",
  },
};

function EmergencyGroupLabel({ section, count }: { section: EmergencySection; count: number }) {
  const { title, note, symbol, text, tint } = sectionLook[section];
  return (
    <View className="min-w-0 shrink flex-row items-center gap-1.5">
      <SymbolView name={symbol} size={13} tintColorClassName={tint} />
      <Text accessibilityRole="header" className={cn("shrink text-[13px] font-t3-bold", text)}>
        {title}
      </Text>
      <Text className="text-[13px] tabular-nums text-foreground-muted">{count}</Text>
      {note ? (
        <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">
          {note}
        </Text>
      ) : null}
    </View>
  );
}

/** How much of the Factory a room without pinned emergencies can speak for. */
type RoomFreshness = "verified" | "partial" | "stale";

/** Nothing on the HUD. Only a current board from every Factory, with nothing ongoing, is clear. */
function EmergencyQuiet({
  monitoring,
  freshness,
}: {
  monitoring: number;
  freshness: RoomFreshness;
}) {
  const clear = freshness === "verified" && monitoring === 0;
  const watched = `${monitoring} ${monitoring === 1 ? "emergency is" : "emergencies are"} still being monitored below.`;
  return (
    <View
      accessible
      accessibilityLiveRegion="polite"
      className={cn(
        "items-center gap-2 rounded-2xl border border-border bg-card px-5",
        monitoring ? "py-5" : "py-10",
      )}
    >
      <SymbolView
        name={clear ? "checkmark.shield" : monitoring ? "eye" : "exclamationmark.shield"}
        size={monitoring ? 22 : 28}
        tintColorClassName={
          clear
            ? "accent-adaptive-emerald-700-300"
            : monitoring
              ? "accent-adaptive-sky-600-400"
              : "accent-adaptive-amber-700-300"
        }
      />
      <Text className="text-center text-[15px] font-t3-bold text-foreground">
        {clear
          ? "All clear. No active emergencies."
          : monitoring
            ? "Nothing on the Emergency HUD"
            : "No emergencies reported"}
      </Text>
      <Text className="text-center text-[13px] leading-[18px] text-foreground-muted">
        {monitoring
          ? watched
          : clear
            ? "Nothing is pinned to the Emergency HUD and no emergency is running."
            : freshness === "stale"
              ? "This is the last known board. Reconnect to verify it."
              : "Not every connected Factory has reported, so this is not verified."}
      </Text>
    </View>
  );
}

function EmergencySections<Entry>({
  pinned,
  monitoring,
  resolved,
  lead = [],
  freshness,
  missing,
  focus,
  isFocused,
  entryKey,
  renderCard,
}: Record<EmergencySection, readonly Entry[]> & {
  /** Rows above the room, such as why it stands in for another view. */
  lead?: readonly RoomRow[] | undefined;
  freshness: RoomFreshness;
  /** A link asked for an incident that no reachable server has. */
  missing: boolean;
  focus: string | undefined;
  isFocused: (entry: Entry, focus: string) => boolean;
  entryKey: (entry: Entry) => string;
  renderCard: (entry: Entry, section: EmergencySection, focused: boolean) => ReactNode;
}) {
  const focused = (entry: Entry) => !!focus && isFocused(entry, focus);
  // A new link starts over, so one to a resolved incident always shows its card.
  const [history, setHistory] = useState<{ focus: string | undefined; open: boolean }>();
  const historyOpen = history && history.focus === focus ? history.open : resolved.some(focused);
  const cards = (section: EmergencySection, entries: readonly Entry[]) =>
    entries.map((entry): RoomRow => ({
      key: entryKey(entry),
      type: "card",
      node: renderCard(entry, section, focused(entry)),
    }));
  const target = [...pinned, ...monitoring, ...resolved].find(focused);
  const rows: RoomRow[] = [
    ...lead,
    ...(freshness === "stale"
      ? [
          {
            key: "stale",
            type: "note",
            node: (
              <RoomNote warning>
                Reconnecting to the Factory. This is the last known board.
              </RoomNote>
            ),
          },
        ]
      : []),
    ...(missing
      ? [
          {
            key: "missing",
            type: "note",
            node: (
              <RoomNote>
                This incident is no longer available. It may have been closed or removed.
              </RoomNote>
            ),
          },
        ]
      : []),
    ...(pinned.length
      ? [
          {
            key: "label:pinned",
            type: "label",
            node: <EmergencyGroupLabel section="pinned" count={pinned.length} />,
          },
          ...cards("pinned", pinned),
        ]
      : [
          {
            key: "quiet",
            type: "quiet",
            node: <EmergencyQuiet monitoring={monitoring.length} freshness={freshness} />,
          },
        ]),
    ...(monitoring.length
      ? [
          {
            key: "label:monitoring",
            type: "label",
            gap: "section" as const,
            node: <EmergencyGroupLabel section="monitoring" count={monitoring.length} />,
          },
          ...cards("monitoring", monitoring),
        ]
      : []),
    ...(resolved.length
      ? [
          {
            key: "label:resolved",
            type: "toggle",
            gap: "section" as const,
            node: (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: historyOpen }}
                className="min-h-[44px] flex-row items-center gap-1.5 active:opacity-70"
                onPress={() => setHistory({ focus, open: !historyOpen })}
              >
                <EmergencyGroupLabel section="resolved" count={resolved.length} />
                <View className="ml-auto">
                  <SymbolView
                    name={historyOpen ? "chevron.down" : "chevron.right"}
                    size={12}
                    tintColorClassName="accent-foreground-muted"
                  />
                </View>
              </Pressable>
            ),
          },
          ...(historyOpen ? cards("resolved", resolved) : []),
        ]
      : []),
  ];
  return <RoomList rows={rows} revealKey={target ? entryKey(target) : undefined} />;
}

/** One quiet sentence about what a room can or cannot show. */
export function RoomNote({
  warning = false,
  children,
}: {
  warning?: boolean;
  children: ReactNode;
}) {
  return (
    <Text
      accessibilityLiveRegion="polite"
      className={cn(
        "text-[13px] leading-[18px]",
        warning ? "text-adaptive-amber-700-300" : "text-foreground-muted",
      )}
    >
      {children}
    </Text>
  );
}

/** A server's own answer about one incident, in the shape its board lists them. */
function boardIncident(incident: UnifiedIncident): FactoryIncident {
  const known = (status: string) =>
    status === "stalled" || status === "green" ? status : ("recovering" as const);
  return {
    ...incident,
    affectedCustomers: incident.affectedCustomers.map((customer) => ({
      ...customer,
      status: known(customer.status),
      detectors: customer.detectors.map((detector) => ({
        ...detector,
        status: known(detector.status),
      })),
    })),
  };
}

interface IncidentLookup {
  readonly owner: FleetIncident | undefined;
  readonly loading: boolean;
}

/**
 * The incident a link names when no board lists it, asked of every live server at once. The query
 * is the one Incident Command reads, so moving between the two repeats no request.
 */
const incidentLookupAtom = Atom.family((refs: string) =>
  Atom.make((get): IncidentLookup => {
    let loading = false;
    if (refs)
      for (const incidentId of refs.split("\n"))
        for (const { environmentId, status, board } of get(focusEnvironment.servers)) {
          if (status !== "live" || !board?.incidentFeed) continue;
          const result = get(focusEnvironment.incident({ environmentId, incidentId }));
          const feed = AsyncResult.getOrElse(result, () => null);
          const incident = feed?.incidents[0];
          if (feed && incident)
            return {
              owner: {
                environmentId,
                incident: boardIncident(incident),
                serverTime: feed.serverTime,
              },
              loading: false,
            };
          if (result._tag === "Initial") loading = true;
        }
    return { owner: undefined, loading };
  }),
);

function IncidentRoom({ focus, focusTaskId, lead }: EmergencyRoomProps) {
  const servers = useAtomValue(focusEnvironment.servers);
  const refs = [...new Set([focus, focusTaskId])].filter((ref): ref is string => !!ref);
  const all = fleetAllIncidents(servers);
  const local = refs.map((ref) => findIncidentByRef(all, ref)).find((entry) => !!entry);
  const lookup = useAtomValue(incidentLookupAtom(local ? "" : refs.join("\n")));
  const owner = local ?? lookup.owner;
  const entries =
    owner && !local && !all.some(({ incident }) => incident.id === owner.incident.id)
      ? [...all, owner]
      : all;
  const live = servers.some(({ status, board }) => status === "live" && !!board?.incidentFeed);
  const complete = servers.every(
    (server) =>
      server.status !== "loading" &&
      (!isFactoryIncidentServer(server) ||
        (server.status === "live" && !!server.board?.incidentFeed)),
  );
  return (
    <EmergencySections
      {...incidentRoom(fleetIncidents(servers), entries)}
      lead={lead}
      freshness={!live ? "stale" : complete ? "verified" : "partial"}
      missing={refs.length > 0 && !owner && live && !lookup.loading}
      focus={owner?.incident.id}
      isFocused={({ incident }, id) => incident.id === id}
      entryKey={({ incident }) => `incident:${incident.id}`}
      renderCard={(entry, section, focused) => (
        <IncidentCard entry={entry} section={section} focused={focused} />
      )}
    />
  );
}

/** The room for a Factory that predates its own incident feed: one card per emergency task. */
function TaskEmergencyRoom({ focus, focusTaskId, lead }: EmergencyRoomProps) {
  const servers = useAtomValue(focusEnvironment.servers);
  const { room, loading } = useAtomValue(emergencyRoomAtom);
  const wanted = focusTaskId ?? focus;
  const isFocused = ({ task }: LocatedRun, id: string) =>
    task.id === id || (!!focus && task.incidentKey === focus);
  const live = servers.some(({ status, board }) => status === "live" && !!board?.board);
  const complete = servers.every(
    (server) =>
      server.status !== "loading" && (!isFactoryIncidentServer(server) || server.status === "live"),
  );
  return (
    <EmergencySections
      {...room}
      lead={lead}
      freshness={!live ? "stale" : complete ? "verified" : "partial"}
      missing={
        !!wanted &&
        live &&
        !loading &&
        ![...room.pinned, ...room.monitoring, ...room.resolved].some((entry) =>
          isFocused(entry, wanted),
        )
      }
      focus={wanted}
      isFocused={isFocused}
      entryKey={({ task }) => `task:${task.id}`}
      renderCard={(entry, section, focused) => (
        <EmergencyCard entry={entry} section={section} focused={focused} />
      )}
    />
  );
}

interface EmergencyRoomProps {
  focus?: string | undefined;
  focusTaskId?: string | undefined;
  /** Rows above the room, such as why it stands in for another view. */
  lead?: readonly RoomRow[] | undefined;
}

/**
 * The room while the Factory is connected: every outage it knows, in the three places a
 * person looks for one. The incident cards stay for a server without it.
 */
export function EmergencyRoom(props: EmergencyRoomProps) {
  const hasFeed = useAtomValue(focusEnvironment.servers, hasFactoryIncidentFeed);
  return hasFeed ? <IncidentRoom {...props} /> : <TaskEmergencyRoom {...props} />;
}
