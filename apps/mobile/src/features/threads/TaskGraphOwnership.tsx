/**
 * The Owner axis and the Factory's own state, as the Task Graph draws them: the badge on a card,
 * the strip above the list, the health sheet behind it, and the gate a task waits on.
 */
import { focusTime } from "@t3tools/client-runtime/state/focus";
import { landmark, type GraphIndex, type Task } from "@t3tools/client-runtime/state/task-graph";
import type { FactoryGate } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { cn } from "../../lib/cn";
import {
  gateOptionLabel,
  gateQuestion,
  laneLoad,
  taskAutonomy,
  type FactoryStats,
  type TaskOwner,
} from "./taskOwnership";

const ownerSymbols: Record<Exclude<TaskOwner, "teammate">, AppSymbolName> = {
  auto: "robot",
  you: "person.crop.circle",
  escalated: "exclamationmark.triangle",
};

/** The three owner names, shared by the badge, the filter chips and the inspector. */
export function useOwnerLabel() {
  const gt = useGT();
  return (owner: TaskOwner) =>
    owner === "auto"
      ? gt({ context: "task owner: the Factory runs it without a person" })`Auto`
      : owner === "you"
        ? gt({ context: "task owner: the task waits on the person reading" })`For you`
        : owner === "escalated"
          ? gt({ context: "task owner: an automatic task that stopped to ask a person" })`Escalated`
          : "";
}

/** Auto stays quiet, For you takes the accent, Escalated is the only amber one. */
export function OwnerBadge({ owner, compact = false }: { owner: TaskOwner; compact?: boolean }) {
  const label = useOwnerLabel();
  if (owner === "teammate") return null;
  return (
    <View
      accessibilityLabel={label(owner)}
      className={cn(
        "shrink-0 flex-row items-center gap-1 rounded-full py-px",
        compact ? "px-1" : "px-1.5",
        owner === "escalated"
          ? "bg-adaptive-amber-700-300/15"
          : owner === "you"
            ? "bg-primary/15"
            : "bg-subtle-strong",
      )}
    >
      <SymbolView
        name={ownerSymbols[owner]}
        size={11}
        tintColorClassName={
          owner === "escalated"
            ? "accent-adaptive-amber-700-300"
            : owner === "you"
              ? "accent-primary"
              : "accent-foreground-muted"
        }
      />
      {compact ? null : (
        <Text
          numberOfLines={1}
          className={cn(
            "text-[11px] leading-[15px] font-t3-medium",
            owner === "escalated"
              ? "text-adaptive-amber-700-300"
              : owner === "you"
                ? "text-primary-text"
                : "text-foreground-muted",
          )}
        >
          {label(owner)}
        </Text>
      )}
    </View>
  );
}

function useGateKindLabel() {
  const gt = useGT();
  return (kind: FactoryGate["kind"]) =>
    kind === "plan_approval"
      ? gt`Plan approval`
      : kind === "review"
        ? gt({ context: "gate kind: finished work waits for a person to review it" })`Review`
        : kind === "triage"
          ? gt({ context: "gate kind: a new task waits to be sorted" })`Triage`
          : kind === "retry_limit"
            ? gt`Retry limit`
            : gt`Andon cord`;
}

/** Who a stopped task now waits on. An automatic task that stopped names the handover. */
function useAskLabel() {
  const gt = useGT();
  return (task: Pick<Task, "autonomy" | "mode">, teammateName: string | null) =>
    teammateName
      ? gt`Needs ${{ owner: teammateName }}`
      : taskAutonomy(task) === "auto"
        ? gt`Auto → Needs you`
        : gt`Needs you`;
}

/** Two lines on why a task waits on a person: the gate's question, or the agent's raised hand. */
export function TaskAsk({
  task,
  escalated,
  teammateName,
}: {
  task: Task;
  escalated: boolean;
  teammateName: string | null;
}) {
  const gt = useGT();
  const kindLabel = useGateKindLabel();
  const askLabel = useAskLabel();
  const gate = task.gate ?? null;
  if (!gate && !escalated) return null;
  return (
    <View
      className={cn(
        "flex-row items-start gap-1.5 rounded-lg px-2 py-1.5",
        escalated ? "bg-adaptive-amber-700-300/10" : "bg-primary/10",
      )}
    >
      <View className="pt-0.5">
        <SymbolView
          name={escalated ? "exclamationmark.triangle" : "questionmark.bubble"}
          size={12}
          tintColorClassName={escalated ? "accent-adaptive-amber-700-300" : "accent-primary"}
        />
      </View>
      <Text numberOfLines={2} className="min-w-0 flex-1 text-xs leading-[17px] text-foreground">
        <Text
          className={cn(
            "font-t3-bold",
            escalated ? "text-adaptive-amber-700-300" : "text-primary-text",
          )}
        >
          {escalated ? askLabel(task, teammateName) : gate ? kindLabel(gate.kind) : ""}
        </Text>
        {"  "}
        {gateQuestion(task) ?? gt`The agent is waiting on your answer.`}
      </Text>
    </View>
  );
}

function useLaneLabel() {
  const gt = useGT();
  return (lane: string) => {
    const key = lane.trim().toLowerCase();
    if (key === "repair") return gt({ context: "Factory lane: fixes for broken things" })`Repair`;
    if (key === "product") return gt({ context: "Factory lane: product features" })`Product`;
    if (key === "hardening")
      return gt({ context: "Factory lane: reliability and safety work" })`Hardening`;
    // A lane this client does not know keeps the Factory's own name.
    return lane.charAt(0).toUpperCase() + lane.slice(1);
  };
}

/**
 * Where the Factory has a task, for the Progress side: its lane, which attempt this is and how
 * far delivery got. A card has room for less, and a first attempt is the normal case there.
 */
export function useProgressDetail() {
  const gt = useGT();
  const laneLabel = useLaneLabel();
  return (task: Pick<Task, "lane" | "attemptNum" | "deliveryStage">, full = false) => {
    const stage = task.deliveryStage;
    const delivery =
      stage === "intent"
        ? gt`Ship intent`
        : stage === "pr_verified"
          ? gt`PR verified`
          : stage === "enqueue_pending"
            ? gt({ context: "delivery step: about to enter the merge queue" })`Queueing`
            : stage === "enqueued"
              ? gt`In merge queue`
              : stage === "merged"
                ? gt`Merged`
                : stage === "evicted"
                  ? gt`Evicted from queue`
                  : stage === "superseded"
                    ? gt`Superseded`
                    : null;
    const attempt =
      task.attemptNum && (full || task.attemptNum > 1)
        ? gt`Attempt ${{ number: task.attemptNum }}`
        : null;
    const lane = full && task.lane ? gt`${{ lane: laneLabel(task.lane) }} lane` : null;
    return [lane, attempt, delivery].filter(Boolean).join(" · ") || null;
  };
}

const laneSymbols: Record<string, AppSymbolName> = {
  repair: "wrench.and.screwdriver",
  product: "cube",
  hardening: "checkmark.shield",
};

/** One line of Factory state above the graph. It turns red when Auto work cannot launch. */
export function FactoryStrip({ stats, onPress }: { stats: FactoryStats; onPress: () => void }) {
  const gt = useGT();
  const ownerLabel = useOwnerLabel();
  const alarm = stats.level === "critical";
  const cells = [
    { key: "running", text: gt`${{ count: stats.running }} running`, tone: "plain" },
    { key: "queued", text: gt`${{ count: stats.queued }} queued`, tone: "plain" },
    {
      key: "escalated",
      text: gt`${{ count: stats.escalated }} escalated`,
      tone: stats.escalated > 0 ? "amber" : "plain",
    },
    // Nothing reports this while Check-In still runs the Factory, and a zero would claim it does.
    ...(stats.unlaunchable === null
      ? []
      : [
          {
            key: "unlaunchable",
            text: gt`${{ count: stats.unlaunchable }} unlaunchable`,
            tone: stats.unlaunchable > 0 ? "rose" : "plain",
          },
        ]),
  ];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={ownerLabel("auto") + ": " + cells.map((cell) => cell.text).join(" · ")}
      accessibilityHint={gt`Factory health`}
      className="min-h-[44px] justify-center px-3 pb-1.5 active:opacity-60"
      onPress={onPress}
    >
      <View
        className={cn(
          "flex-row items-center gap-2 rounded-2xl border px-3 py-2",
          alarm
            ? "border-adaptive-rose-600-400/55 bg-adaptive-rose-600-400/10"
            : "border-border bg-card",
        )}
      >
        <SymbolView
          name={alarm ? "exclamationmark.triangle" : "robot"}
          size={14}
          tintColorClassName={alarm ? "accent-adaptive-rose-600-400" : "accent-foreground-muted"}
        />
        <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-x-1.5">
          <Text
            className={cn(
              "text-xs font-t3-bold",
              alarm ? "text-adaptive-rose-600-400" : "text-foreground",
            )}
          >
            {ownerLabel("auto")}
          </Text>
          {cells.map((cell, at) => (
            <Text
              key={cell.key}
              className={cn(
                "text-xs tabular-nums text-foreground-muted",
                cell.tone === "amber" && "font-t3-medium text-adaptive-amber-700-300",
                cell.tone === "rose" && "font-t3-bold text-adaptive-rose-600-400",
              )}
            >
              {cell.text}
              {/* The dot trails its number, so a wrapped line never starts with one. */}
              {at < cells.length - 1 ? <Text className="text-foreground-muted"> ·</Text> : null}
            </Text>
          ))}
        </View>
        {stats.level === "warn" ? (
          <View className="size-2 shrink-0 rounded-full bg-adaptive-amber-700-300" />
        ) : null}
        <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
      </View>
    </Pressable>
  );
}

function SectionTitle({ children }: { children: string }) {
  return <Text className="text-xs font-t3-medium text-foreground-muted">{children}</Text>;
}

function Warning({
  severity,
  title,
  summary,
  link,
  onPress,
}: {
  severity: "info" | "warn" | "critical";
  title: string;
  summary: string;
  /** The task a warning is about. Tapping the row opens it. */
  link?: string | undefined;
  onPress?: (() => void) | undefined;
}) {
  const gt = useGT();
  const critical = severity === "critical";
  return (
    <Pressable
      accessibilityRole={onPress ? "button" : "text"}
      accessibilityHint={onPress ? gt`Task details` : undefined}
      disabled={!onPress}
      className={cn(
        "min-h-[44px] flex-row items-start gap-2 rounded-xl px-3 py-2.5 active:opacity-70",
        critical ? "bg-adaptive-rose-600-400/10" : "bg-secondary",
      )}
      onPress={onPress}
    >
      <View className="pt-0.5">
        <SymbolView
          name={severity === "info" ? "info.circle" : "exclamationmark.triangle"}
          size={14}
          tintColorClassName={
            critical
              ? "accent-adaptive-rose-600-400"
              : severity === "warn"
                ? "accent-adaptive-amber-700-300"
                : "accent-foreground-muted"
          }
        />
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text
          className={cn(
            "text-sm font-t3-medium text-foreground",
            critical && "text-adaptive-rose-600-400",
          )}
        >
          {title}
        </Text>
        {summary ? (
          <Text className="text-xs leading-[17px] text-foreground-muted">{summary}</Text>
        ) : null}
        {link ? (
          <Text numberOfLines={1} className="text-xs font-t3-medium text-primary-text">
            {link}
          </Text>
        ) : null}
      </View>
      {onPress ? (
        <View className="self-center">
          <SymbolView name="chevron.right" size={13} tintColorClassName="accent-foreground-muted" />
        </View>
      ) : null}
    </Pressable>
  );
}

/** Lane load and whatever is stuck. A warning about a task opens that task. */
export function FactoryHealthSheet({
  stats,
  index,
  onClose,
  onPick,
}: {
  stats: FactoryStats;
  index: GraphIndex;
  onClose: () => void;
  onPick: (id: string) => void;
}) {
  const gt = useGT();
  const laneLabel = useLaneLabel();
  const live = stats.source === "factory";
  const unlaunchable = stats.unlaunchable ?? 0;
  const tiles = [
    {
      key: "running",
      label: gt({ context: "count of Factory tasks" })`Running`,
      count: stats.running,
      tone: "accent",
    },
    {
      key: "queued",
      label: gt({ context: "count of Factory tasks" })`Queued`,
      count: stats.queued,
      tone: "plain",
    },
    {
      key: "shipped",
      label: gt({ context: "count of Factory tasks" })`Shipped`,
      count: stats.shipped,
      tone: "plain",
    },
    {
      key: "escalated",
      label: gt({ context: "count of Factory tasks" })`Escalated`,
      count: stats.escalated,
      tone: "amber",
    },
  ];
  return (
    <Sheet title={gt`Factory health`} onClose={onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 px-5 pt-2 pb-8"
      >
        <View className="gap-3">
          <View className="flex-row items-center gap-1.5">
            <View
              className={cn(
                "size-2 rounded-full",
                !live
                  ? "bg-foreground-muted"
                  : stats.connected
                    ? "bg-adaptive-emerald-700-300"
                    : "bg-adaptive-rose-600-400",
              )}
            />
            <Text
              className={cn(
                "text-xs text-foreground-muted",
                live && !stats.connected && "text-adaptive-rose-600-400",
              )}
            >
              {!live
                ? gt`Counted from Check-In`
                : stats.connected
                  ? gt({ context: "the Factory is reporting right now" })`Live`
                  : gt({ context: "the Factory reported only part of its state" })`Incomplete`}
            </Text>
          </View>
          <View className="flex-row gap-2">
            {tiles.map((tile) => (
              <View
                key={tile.key}
                accessible
                accessibilityLabel={`${tile.label} ${tile.count}`}
                className="min-w-0 flex-1 gap-0.5 rounded-xl bg-secondary px-2.5 py-2"
              >
                <Text
                  className={cn(
                    "text-lg font-t3-bold tabular-nums text-foreground",
                    tile.count > 0 && tile.tone === "accent" && "text-primary-text",
                    tile.count > 0 && tile.tone === "amber" && "text-adaptive-amber-700-300",
                  )}
                >
                  {tile.count}
                </Text>
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}
                  className="text-[11px] leading-[15px] text-foreground-muted"
                >
                  {tile.label}
                </Text>
              </View>
            ))}
          </View>
        </View>
        <View className="gap-3">
          <SectionTitle>{gt`Lanes`}</SectionTitle>
          {stats.lanes.length ? (
            stats.lanes.map((lane) => {
              const name = laneLabel(lane.lane);
              return (
                <View
                  key={lane.lane}
                  accessible
                  accessibilityLabel={gt`${{ lane: name }}: ${{ active: lane.active }} of ${{ cap: lane.cap }} running, ${{ queued: lane.queued }} queued`}
                  className="gap-1.5"
                >
                  <View className="flex-row items-center gap-2">
                    <SymbolView
                      name={laneSymbols[lane.lane.trim().toLowerCase()] ?? "circle"}
                      size={14}
                      tintColorClassName="accent-foreground-muted"
                    />
                    <Text
                      numberOfLines={1}
                      className="min-w-0 flex-1 text-sm font-t3-medium text-foreground"
                    >
                      {name}
                    </Text>
                    <Text className="text-xs tabular-nums text-foreground-muted">
                      {gt`${{ count: lane.queued }} queued`}
                    </Text>
                    <Text className="text-sm font-t3-bold tabular-nums text-foreground">
                      {lane.active} / {lane.cap}
                    </Text>
                  </View>
                  <View className="h-1.5 overflow-hidden rounded-full bg-secondary">
                    <View
                      className="h-full rounded-full bg-primary"
                      style={{ width: `${Math.round(laneLoad(lane) * 100)}%` }}
                    />
                  </View>
                </View>
              );
            })
          ) : (
            <Text className="text-sm text-foreground-muted">
              {live
                ? gt`The Factory reported no lanes.`
                : gt`Lane load shows once the Factory runs this work. Check-In has no lanes.`}
            </Text>
          )}
        </View>
        <View className="gap-2">
          <SectionTitle>{gt`Warnings`}</SectionTitle>
          {unlaunchable > 0 ? (
            <Warning
              severity="critical"
              title={gt`${{ count: unlaunchable }} unlaunchable`}
              summary={gt`The Factory cannot launch this Auto work as it stands.`}
            />
          ) : null}
          {stats.items.map((item) => {
            const task = item.taskId ? index.tasks.get(item.taskId) : undefined;
            return (
              <Warning
                key={item.key}
                severity={item.severity}
                title={item.title}
                summary={item.summary}
                link={task ? landmark(task) : undefined}
                onPress={task ? () => onPick(task.id) : undefined}
              />
            );
          })}
          {unlaunchable > 0 || stats.items.length ? null : (
            <View className="flex-row items-center gap-2">
              {live ? (
                <SymbolView
                  name="checkmark.circle"
                  size={14}
                  tintColorClassName="accent-adaptive-emerald-700-300"
                />
              ) : null}
              <Text className="min-w-0 flex-1 text-sm text-foreground-muted">
                {live ? gt`Nothing is stuck.` : gt`Warnings show once the Factory runs this work.`}
              </Text>
            </View>
          )}
        </View>
      </ScrollView>
    </Sheet>
  );
}

/**
 * The Andon cord: the stop a task waits at, with one button per answer it offers. An escalation
 * is the Factory pulling the cord on work it was running itself, so that one reads as a warning.
 */
export function GateCard({
  task,
  teammateName,
  disabled,
  readOnly,
  onResolve,
}: {
  task: Task;
  /** A teammate's gate is theirs to answer, even for someone who may edit the graph. */
  teammateName: string | null;
  disabled: boolean;
  readOnly: boolean;
  /** Resolves true once the Factory took the answer. */
  onResolve: (optionId: string, note: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const kindLabel = useGateKindLabel();
  const askLabel = useAskLabel();
  const [note, setNote] = useState("");
  const gate = task.gate ?? null;
  const escalated = !!task.escalated;
  if (!gate && !escalated) return null;
  const raised = gate ? focusTime(gate.raisedAt, true) : "";
  // The recommended answer leads, so it sits under the thumb.
  const options = [...(gate?.options ?? [])].sort(
    (a, b) => Number(!!b.recommended) - Number(!!a.recommended),
  );
  const noteLabel = gt`Add a note for the agent (optional)`;
  return (
    <View
      className={cn(
        "gap-3 rounded-2xl border p-3",
        escalated
          ? "border-adaptive-amber-700-300/45 bg-adaptive-amber-700-300/10"
          : "border-primary/40 bg-primary/10",
      )}
    >
      <View className="flex-row items-center gap-2">
        <SymbolView
          name={escalated ? "exclamationmark.triangle" : "questionmark.bubble"}
          size={15}
          tintColorClassName={escalated ? "accent-adaptive-amber-700-300" : "accent-primary"}
        />
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          className={cn(
            "shrink text-sm font-t3-bold",
            escalated ? "text-adaptive-amber-700-300" : "text-primary-text",
          )}
        >
          {escalated ? askLabel(task, teammateName) : gt`Waiting on you`}
        </Text>
        {gate ? (
          <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
            {kindLabel(gate.kind)}
          </Text>
        ) : (
          <View className="min-w-0 flex-1" />
        )}
        {raised ? (
          <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">{raised}</Text>
        ) : null}
      </View>
      <Text selectable className="text-[15px] leading-5 font-t3-medium text-foreground">
        {gateQuestion(task) ?? gt`The agent stopped and is waiting on your answer in its chat.`}
      </Text>
      {options.length ? (
        <>
          {readOnly ? null : (
            <AppTextInput
              accessibilityLabel={noteLabel}
              placeholder={noteLabel}
              value={note}
              maxLength={500}
              editable={!disabled}
              onChangeText={setNote}
              className="min-h-[44px] rounded-xl border border-border bg-screen px-3 py-2 text-sm text-foreground"
            />
          )}
          <View className="gap-2">
            {options.map((option) => (
              <Button
                key={option.id}
                fullWidth
                tone={option.recommended ? "primary" : "secondary"}
                label={
                  option.recommended
                    ? gt`${{ option: gateOptionLabel(option) }} · Recommended`
                    : gateOptionLabel(option)
                }
                disabled={disabled}
                onPress={() =>
                  void onResolve(option.id, note).then((taken) => {
                    if (taken) setNote("");
                  })
                }
              />
            ))}
          </View>
        </>
      ) : null}
      {readOnly ? <Text className="text-xs text-foreground-muted">{gt`Read only`}</Text> : null}
    </View>
  );
}
