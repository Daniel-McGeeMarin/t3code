// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  activeTurn,
  canInterruptWait,
  canReopenTask,
  cleanEmergencyTitle,
  deliveryPrLink,
  evictionAction,
  findIncidentByRef,
  findIncidentForTaskOrThread,
  fleetAllIncidents,
  incidentContextChatLinks,
  incidentLivePhase,
  isReleasePaused,
  isReviewTurn,
  releasePauseReason,
  remainingMs,
  starterTurnName,
  taskEmergencyLivePhase,
  turnEndingName,
  turnsAlert,
  latestWorkChat,
  waitTargetName,
  workTurnChatInfo,
  type FleetIncident,
} from "@t3tools/client-runtime/state/factory-board";
import { taskNeighbors } from "@t3tools/client-runtime/state/factory-agent-graph";
import { taskStopKey } from "@t3tools/client-runtime/state/factory-overview";
import { focusTime, taskRosterKey } from "@t3tools/client-runtime/state/focus";
import {
  getCachedGraphIndex,
  isDependencyWaitingTask,
  landmark,
  mergeTaskDetail,
  teammate,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import { watchClock } from "@t3tools/client-runtime/state/war-room";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import type { FactoryTurn } from "@t3tools/contracts/factory";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Sheet } from "../../components/ui/Sheet";
import { cn } from "../../lib/cn";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";
import { jumpToTurn, TaskAgentGraph, turnHistory, useViewedTurn } from "./FactoryAgentGraph";
import { FactoryDecisionCard } from "./FactoryDecisionCard";
import { ChatTag, factoryPanel, PillButton, ReviewBadge, ReviewsToggle } from "./factoryLook";
import {
  DeliveryRail,
  OwnerPanel,
  ProgressLine,
  type SubmitFactoryAction,
} from "./FactoryTaskParts";
import {
  currentChat,
  needsRunDetail,
  nodeRun,
  runLabel,
  turnDestination,
  type FactoryRun,
  type LocatedRun,
} from "./factoryRun";
import {
  emergencySurface,
  EmergencyPhasePill,
  EmergencyRolePill,
  IncidentCustomers,
  IncidentFacts,
} from "./IncidentParts";
import { lineupCandidate, lineupState, taskBlockers } from "./taskGraphFlow";
import { TaskMarkdown } from "./TaskMarkdown";
import { graphReadOnly } from "./taskOwnership";
import { useEmergencyThreadDisplay } from "./useEmergencyThreadTitle";
import { useFactoryAction } from "./useFactoryAction";
import { useFactoryLineup } from "./useFactoryRoster";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { useVisibleSecondClock } from "./use-visible-second-clock";

const shownTicks = 8;

interface TurnProgressProps {
  task: FactoryRun;
  onPress?: () => void;
  /** Open blockers for a healthy dependency wait, replacing generic "Ready"/"Not started" copy. */
  waitingBlockers?: number | undefined;
}

/** A task's turns as ticks, with where it stands. Over one of its chats it marks that chat's turn. */
export function TurnProgress({
  chat,
  ...props
}: TurnProgressProps & {
  /** The chat on screen, and the server the task came from. */
  chat?: { readonly ref: ScopedThreadRef; readonly environmentId: EnvironmentId } | undefined;
}) {
  return chat ? <ViewedTurnProgress {...props} {...chat} /> : <TurnPill {...props} />;
}

function ViewedTurnProgress({
  ref: chat,
  environmentId,
  ...props
}: TurnProgressProps & { ref: ScopedThreadRef; environmentId: EnvironmentId }) {
  return <TurnPill {...props} viewed={useViewedTurn(props.task, environmentId, chat)} />;
}

function TurnPill({
  task,
  onPress,
  waitingBlockers,
  viewed,
}: TurnProgressProps & { viewed?: FactoryTurn | undefined }) {
  const gt = useGT();
  const { all, work } = turnHistory(task);
  // Reviews stay out of the count, unless one of them is the chat on screen.
  const ticks = (
    !work.length
      ? all
      : viewed && isReviewTurn(viewed)
        ? all.filter((turn) => !isReviewTurn(turn) || turn.id === viewed.id)
        : work
  ).slice(-shownTicks);
  const live = task.activeAgent?.turnId ?? activeTurn(task)?.id;
  const waiting = !!waitingBlockers && waitingBlockers > 0;
  const earlier = viewed && viewed.id !== live && viewed.id !== all.at(-1)?.id ? viewed : null;
  const label = earlier
    ? `${starterTurnName[earlier.role]} · turn ${earlier.turnSeq}`
    : runLabel(task, waitingBlockers);
  const paused = isReleasePaused(task);
  const amber = !waiting && (paused || task.state === "waiting_human");
  const pill = (
    <View
      className={cn(
        "max-w-full flex-row items-center gap-1.5 self-start rounded-full px-2 py-1",
        amber ? "bg-adaptive-amber-700-300/15" : "bg-secondary",
      )}
    >
      {ticks.length ? (
        <View className="h-3 flex-row items-center gap-0.5">
          {ticks.map((turn) => (
            <View
              key={turn.id}
              className={cn(
                "rounded-full",
                turn.id === viewed?.id ? "w-1.5" : "w-1",
                turn.id === live
                  ? "h-3 bg-primary"
                  : turn.id === viewed?.id
                    ? "h-3 bg-foreground"
                    : turn.state === "ended"
                      ? "h-2 bg-adaptive-emerald-700-300"
                      : "h-2 bg-foreground-muted/40",
              )}
            />
          ))}
        </View>
      ) : null}
      {waiting ? (
        <SymbolView name="clock" size={11} tintColorClassName="accent-foreground-muted" />
      ) : paused ? (
        <SymbolView
          name="exclamationmark.triangle"
          size={11}
          tintColorClassName="accent-adaptive-amber-700-300"
        />
      ) : null}
      <Text
        numberOfLines={1}
        className={cn(
          "shrink text-xs font-t3-medium tabular-nums",
          amber
            ? "text-adaptive-amber-700-300"
            : waiting
              ? "text-foreground-muted"
              : "text-foreground",
        )}
      >
        {label}
      </Text>
      {onPress ? (
        <SymbolView name="chevron.down" size={10} tintColorClassName="accent-foreground-muted" />
      ) : null}
    </View>
  );
  return onPress ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`${{ label }}. Show task and turns`}
      onPress={onPress}
      className="min-h-[44px] max-w-full justify-center self-start active:opacity-60"
    >
      {pill}
    </Pressable>
  ) : (
    pill
  );
}

function SleepCountdown({ until }: { until: string }) {
  const gt = useGT();
  const now = useVisibleSecondClock(true);
  const remaining = remainingMs(until, now);
  if (remaining === null) return null;
  return (
    <View className="gap-1">
      <Text className="text-xl font-t3-bold tabular-nums">
        {remaining ? gt`Wakes in ${{ time: watchClock(remaining) }}` : gt`Wake time reached`}
      </Text>
      <Text className="text-sm text-foreground-muted">{focusTime(until, true)}</Text>
    </View>
  );
}

function ReleasePausedBanner({ task }: { task: FactoryRun }) {
  return (
    <View
      accessibilityRole="alert"
      className="flex-row items-start gap-2.5 rounded-xl border border-adaptive-amber-700-300/35 bg-adaptive-amber-700-300/10 p-3"
    >
      <View className="h-5 justify-center">
        <SymbolView
          name="exclamationmark.triangle"
          size={17}
          tintColorClassName="accent-adaptive-amber-700-300"
        />
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-sm font-t3-bold text-adaptive-amber-700-300">Release paused</Text>
        <Text selectable className="text-sm leading-5">
          {releasePauseReason(task) ?? "Factory has not given a reason yet."}
        </Text>
      </View>
    </View>
  );
}

const shownFailedChecks = 5;

function FailedChecks({ task }: { task: FactoryRun }) {
  const [all, setAll] = useState(false);
  const failed = task.delivery?.failedChecks;
  if (!failed?.length) return null;
  // Matrix shards can report the same check twice; one row says as much as two.
  const checks = new Map(
    failed.map((check) => [[check.name, check.conclusion, check.detailsUrl].join("\n"), check]),
  );
  const hidden = checks.size - shownFailedChecks;
  return (
    <View>
      <Text className="text-sm font-t3-bold">Failed checks</Text>
      {[...checks].slice(0, all ? undefined : shownFailedChecks).map(([key, check]) => {
        const url = check.detailsUrl?.startsWith("https://") ? check.detailsUrl : null;
        const conclusion = check.conclusion.replaceAll("_", " ");
        return (
          <Pressable
            key={key}
            disabled={!url}
            accessibilityRole={url ? "link" : "text"}
            accessibilityLabel={`${check.name}, ${conclusion}`}
            className={cn(
              "flex-row items-center gap-2 py-1",
              url && "min-h-[44px] active:opacity-60",
            )}
            onPress={() => {
              if (url) void tryOpenWebLink(url);
            }}
          >
            <SymbolView
              name="xmark.circle.fill"
              size={15}
              tintColorClassName="accent-danger-foreground"
            />
            <Text numberOfLines={1} className="min-w-0 flex-1 text-sm">
              {check.name}
            </Text>
            <Text className="text-xs text-foreground-muted">{conclusion}</Text>
            {url ? (
              <SymbolView
                name="arrow.up.right"
                size={12}
                tintColorClassName="accent-foreground-muted"
              />
            ) : null}
          </Pressable>
        );
      })}
      {hidden > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: all }}
          className="min-h-[44px] justify-center self-start pr-4 active:opacity-60"
          onPress={() => setAll(!all)}
        >
          <Text className="text-[13px] font-t3-medium text-primary-text">
            {all ? "Show fewer" : `Show ${hidden} more`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function PullRequestLink({ task }: { task: Parameters<typeof deliveryPrLink>[0] }) {
  const pr = deliveryPrLink(task);
  if (!pr) return null;
  return (
    <Pressable
      accessibilityRole="link"
      className="min-h-[44px] flex-row items-center gap-2 self-start rounded-xl bg-secondary px-3 active:opacity-60"
      onPress={() => void tryOpenWebLink(pr.url, "pull-request")}
    >
      <SymbolView
        name={PullRequestGlyph.pullRequest}
        size={15}
        tintColorClassName="accent-foreground"
      />
      <Text className="text-sm font-t3-medium tabular-nums">
        {pr.number === null ? "View pull request" : `PR #${pr.number}`}
      </Text>
      <SymbolView name="arrow.up.right" size={12} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}

interface DetailsProps extends LocatedRun {
  readonly readOnly: boolean;
  readonly busy: boolean;
  readonly submit: SubmitFactoryAction;
  readonly onOpen: (ref: ScopedThreadRef) => void;
  readonly waitingBlockers?: number | undefined;
  /** The task on the graph. It carries who runs the task and what surrounds it. */
  readonly node?: Task | undefined;
  readonly links?: ReturnType<typeof taskNeighbors> | undefined;
  /** The chat the details open over. */
  readonly chat?: ScopedThreadRef | undefined;
  readonly onPickTask?: ((id: string) => void) | undefined;
  /** The teammate who holds the task. Null for the viewer's own and the Factory's. */
  readonly teammate?: string | null | undefined;
  readonly findTitle?: ((id: string) => string | undefined) | undefined;
}

function FollowUpTurn({ task, environmentId, busy, submit }: DetailsProps) {
  const gt = useGT();
  const action = evictionAction(task);
  const main = action === "evict_main";
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(gt`A fix is needed before release.`);
  const [brief, setBrief] = useState(
    gt`Investigate the issue, fix it and verify the change before shipping again.`,
  );
  if (!action) return null;
  if (!open)
    return (
      <Button label={gt`Evict + follow-up turn`} disabled={busy} onPress={() => setOpen(true)} />
    );
  return (
    <View className="gap-2 rounded-xl border border-danger/40 p-3">
      <Text className="text-sm font-t3-medium">
        {main
          ? gt`Revert from main and start a repair turn`
          : gt`Remove from the merge queue and start a repair turn`}
      </Text>
      <Text className="text-xs text-foreground-muted">{gt`Reason`}</Text>
      <AppTextInput
        accessibilityLabel={gt`Reason`}
        editable={!busy}
        value={reason}
        maxLength={500}
        onChangeText={setReason}
      />
      <Text className="text-xs text-foreground-muted">{gt`Follow-up message`}</Text>
      <AppTextInput
        multiline
        accessibilityLabel={gt`Follow-up message`}
        editable={!busy}
        value={brief}
        maxLength={2000}
        onChangeText={setBrief}
      />
      <Button
        fullWidth
        tone="danger"
        loading={busy}
        disabled={!reason.trim() || !brief.trim()}
        label={main ? gt`Revert from main + start turn` : gt`Evict from MQ + start turn`}
        onPress={async () => {
          if (
            await submit({
              action: "intervene_task",
              environmentId,
              taskId: task.id,
              interveneAction: action,
              reason: reason.trim(),
              brief: brief.trim(),
            })
          )
            setOpen(false);
        }}
      />
      <Button
        fullWidth
        tone="text"
        label={gt`Cancel`}
        disabled={busy}
        onPress={() => setOpen(false)}
      />
    </View>
  );
}

export function ReopenLineupTurn({
  compact = false,
  task,
  environmentId,
  busy,
  submit,
}: Pick<DetailsProps, "task" | "environmentId" | "busy" | "submit"> & {
  /** One of many in a list, so it stays quiet until pressed. */
  compact?: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <Button
        fullWidth
        label={gt`New turn + Lineup`}
        tone={compact ? "secondary" : "primary"}
        loading={busy}
        onPress={() => setOpen(true)}
      />
    );
  return (
    <View className="gap-2 rounded-xl border border-primary/40 p-3">
      <Text className="text-sm font-t3-medium">{gt`Choose the chat for the new turn`}</Text>
      <Button
        fullWidth
        label={gt`Continue from last turn's chat`}
        tone="primary"
        disabled={busy}
        onPress={async () => {
          if (
            await submit({
              action: "reopen_in_lineup",
              environmentId,
              taskId: task.id,
              reuse_thread: true,
            })
          )
            setOpen(false);
        }}
      />
      <Button
        fullWidth
        label={gt`Start new turn in new chat`}
        tone="secondary"
        disabled={busy}
        onPress={async () => {
          if (
            await submit({
              action: "reopen_in_lineup",
              environmentId,
              taskId: task.id,
              reuse_thread: false,
            })
          )
            setOpen(false);
        }}
      />
      <Button
        fullWidth
        tone="text"
        label={gt`Cancel`}
        disabled={busy}
        onPress={() => setOpen(false)}
      />
    </View>
  );
}

const reopenReason = "Reopened from the task details";
const reopenChats = [
  { value: "reuse", label: "Last turn's chat" },
  { value: "new", label: "New chat" },
] as const;

/**
 * Starts another turn on a task that finished, was parked, or waits in a way a person may
 * interrupt. The Factory records why, so the reason is filled in and stays editable.
 */
function ReopenTurn({ task, environmentId, busy, submit }: DetailsProps) {
  const title = canInterruptWait(task) ? "Resume with a brief" : "Reopen turn";
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(reopenReason);
  const [brief, setBrief] = useState("");
  const [chat, setChat] = useState<(typeof reopenChats)[number]["value"]>("reuse");
  if (!canReopenTask(task)) return null;
  if (!open)
    return <Button fullWidth label={title} disabled={busy} onPress={() => setOpen(true)} />;
  return (
    <View className="gap-2 rounded-xl border border-border p-3">
      <Text className="text-sm font-t3-medium">{title}</Text>
      <SegmentedControl options={reopenChats} selected={chat} onSelect={setChat} />
      <Text className="text-xs text-foreground-muted">Reason</Text>
      <AppTextInput
        accessibilityLabel="Reason"
        editable={!busy}
        value={reason}
        maxLength={500}
        onChangeText={setReason}
      />
      <Text className="text-xs text-foreground-muted">Brief for the new turn (optional)</Text>
      <AppTextInput
        multiline
        accessibilityLabel="Brief for the new turn"
        editable={!busy}
        value={brief}
        maxLength={2000}
        onChangeText={setBrief}
      />
      <Button
        fullWidth
        tone="primary"
        loading={busy}
        disabled={!reason.trim()}
        label="Start turn"
        onPress={async () => {
          if (
            await submit({
              action: "intervene_task",
              environmentId,
              taskId: task.id,
              interveneAction: "reopen_turn",
              reason: reason.trim(),
              reuse_thread: chat === "reuse",
              ...(brief.trim() ? { brief: brief.trim() } : {}),
            })
          ) {
            setOpen(false);
            setReason(reopenReason);
            setBrief("");
          }
        }}
      />
      <Button fullWidth tone="text" label="Cancel" disabled={busy} onPress={() => setOpen(false)} />
    </View>
  );
}

/** The rows of an open turn log, newest first. Their chats are only worked out once it opens. */
function TurnLogRows({
  turns,
  task,
  environmentId,
  viewedId,
  onOpen,
}: Pick<DetailsProps, "task" | "environmentId" | "onOpen"> & {
  turns: readonly FactoryTurn[];
  viewedId: string | undefined;
}) {
  const chats = workTurnChatInfo(task, environmentId);
  const latest = turnHistory(task).all.at(-1)?.turnSeq;
  return (
    <>
      {[...turns].reverse().map((turn) => {
        const target = turnDestination(turn, environmentId);
        const turnChat = chats.get(turn.id);
        const time = turn.endedAt ?? turn.startedAt;
        const status = turn.ending
          ? turnEndingName[turn.ending]
          : turn.state === "active"
            ? "Active"
            : turn.state === "queued"
              ? "Queued"
              : "Ended";
        return (
          <Pressable
            key={turn.id}
            disabled={!target}
            accessibilityRole={target ? "button" : "text"}
            accessibilityHint={target ? "Open this turn in chat" : undefined}
            className={cn(
              "min-h-[52px] flex-row items-center gap-2 border-t border-border px-3.5 py-2 active:bg-secondary",
              turn.id === viewedId && "bg-secondary",
            )}
            onPress={() => {
              if (!target) return;
              jumpToTurn(target.ref, target.bookmark, latest);
              onOpen(target.ref);
            }}
          >
            <View className="min-w-0 flex-1 gap-0.5">
              <View className="flex-row flex-wrap items-center gap-x-2 gap-y-1">
                <Text className="shrink text-sm font-t3-medium text-foreground">
                  {`Turn ${turn.turnSeq} · ${starterTurnName[turn.role]}`}
                </Text>
                {isReviewTurn(turn) ? <ReviewBadge /> : null}
                {turnChat ? <ChatTag chat={turnChat} /> : null}
              </View>
              <Text className="text-xs tabular-nums text-foreground-muted">
                {[
                  status,
                  time ? focusTime(time, true) : null,
                  turn.id === viewedId ? "This chat" : target || turnChat ? null : "No chat",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              {turn.brief ? (
                <Text
                  numberOfLines={target ? 2 : undefined}
                  className="pt-0.5 text-[13px] leading-[18px] text-foreground"
                >
                  {turn.brief}
                </Text>
              ) : null}
            </View>
            {target ? (
              <SymbolView
                name="chevron.right"
                size={12}
                tintColorClassName="accent-foreground-muted"
              />
            ) : null}
          </Pressable>
        );
      })}
    </>
  );
}

/** Every turn with its brief and when it ended, which the graph has no room for. */
function TurnLog({
  task,
  environmentId,
  chat,
  onOpen,
}: Pick<DetailsProps, "task" | "environmentId" | "chat" | "onOpen">) {
  const [open, setOpen] = useState(false);
  // Undefined until a person picks. An open review shows itself in the log.
  const [picked, setPicked] = useState<boolean>();
  const viewed = useViewedTurn(task, environmentId, chat);
  const { all, work, reviews: reviewCount } = turnHistory(task);
  if (!all.length) return null;
  const reviews = work.length ? reviewCount : 0;
  const showReviews = picked ?? (!!viewed && isReviewTurn(viewed));
  const turns = reviews && !showReviews ? work : all;
  return (
    <View className={factoryPanel}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Turn log, ${turns.length}`}
        accessibilityState={{ expanded: open }}
        className="min-h-[44px] flex-row items-center gap-2 px-3.5 active:bg-secondary"
        onPress={() => setOpen(!open)}
      >
        <Text className="text-sm font-t3-medium text-foreground">Turn log</Text>
        <Text className="min-w-0 flex-1 text-[13px] tabular-nums text-foreground-muted">
          {turns.length}
        </Text>
        <SymbolView
          name={open ? "chevron.up" : "chevron.down"}
          size={12}
          tintColorClassName="accent-foreground-muted"
        />
      </Pressable>
      {open ? (
        <TurnLogRows
          turns={turns}
          task={task}
          environmentId={environmentId}
          viewedId={viewed?.id}
          onOpen={onOpen}
        />
      ) : null}
      {open && reviews ? (
        <ReviewsToggle
          count={reviews}
          shown={showReviews}
          onToggle={() => setPicked(!showReviews)}
          className="border-t border-border px-3.5"
        />
      ) : null}
    </View>
  );
}

/** Where a shipping task is, what holds it, and what happens once it is live. */
function Shipping({ task }: { task: FactoryRun }) {
  const gt = useGT();
  const wait = task.waitFor;
  return (
    <View className="gap-2.5">
      {isReleasePaused(task) ? <ReleasePausedBanner task={task} /> : null}
      <DeliveryRail task={task} />
      <View className="flex-row flex-wrap items-center gap-x-3">
        <PullRequestLink task={task} />
        <Text className="text-[13px] tabular-nums text-foreground-muted">
          {[
            wait ? gt`Target · ${{ target: waitTargetName[wait.target] }}` : null,
            task.waitDeadlineAt
              ? gt`Deadline · ${{ time: focusTime(task.waitDeadlineAt, true) }}`
              : wait?.deadlineHours != null
                ? gt`Deadline · ${{ hours: wait.deadlineHours }}h`
                : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
      </View>
      <FailedChecks task={task} />
      {wait?.afterWaitRole || wait?.afterWaitItems?.length ? (
        <Text className="px-1 text-sm font-t3-bold">
          {wait.afterWaitRole
            ? gt`Next turn · ${{ role: starterTurnName[wait.afterWaitRole] }}`
            : gt`After release`}
        </Text>
      ) : null}
      {wait?.afterWaitItems?.map((item) => (
        <View key={item} className="flex-row items-start gap-2 px-1">
          <View className="mt-2 size-1.5 rounded-full bg-foreground-muted" />
          <Text selectable className="flex-1 text-sm leading-5">
            {item}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** How a task begins: the role of its first turn, and whether the Factory starts it unasked. */
function StarterMeta({ task }: { task: FactoryRun }) {
  const { autoStart, starterTurn } = task;
  if (autoStart === undefined && !starterTurn) return null;
  return (
    <View className="flex-row flex-wrap gap-1.5">
      <Text className="overflow-hidden rounded-full bg-secondary px-2.5 py-1 text-xs font-t3-medium text-foreground-muted">
        {`Starts with ${starterTurnName[starterTurn ?? "blank"].toLowerCase()}`}
      </Text>
      {autoStart === undefined ? null : (
        <Text
          className={cn(
            "overflow-hidden rounded-full px-2.5 py-1 text-xs font-t3-medium",
            autoStart
              ? "bg-adaptive-blue-600-400/15 text-adaptive-blue-600-400"
              : "bg-secondary text-foreground-muted",
          )}
        >
          {`Auto-start ${autoStart ? "on" : "off"}`}
        </Text>
      )}
    </View>
  );
}

/**
 * One Factory task, in the order a person asks about it: whose it is, what it is doing, what it
 * needs, how far it shipped, and who works on it.
 */
export function FactoryTaskDetails(props: DetailsProps) {
  const gt = useGT();
  const { task, environmentId, readOnly, busy, submit, onOpen, node, links } = props;
  const warning = turnsAlert(task);
  const asking = task.state === "waiting_human";
  const open = task.state !== "done" && task.state !== "trashed";
  const chat = props.teammate ? null : currentChat(task, environmentId);
  // The chat already on screen needs no way into itself.
  const openChat =
    chat && (!props.chat || scopedThreadKey(props.chat) !== scopedThreadKey(chat))
      ? () => onOpen(chat)
      : undefined;
  const markdown = { environmentId, onOpenTask: props.onPickTask, onOpenThread: onOpen };
  // Someone else's task is neither yours nor the Factory's, so the panel would name the wrong owner.
  const owned = node ? !props.teammate : task.autonomy !== undefined;
  return (
    <View className="gap-3.5">
      {open && owned ? (
        <OwnerPanel
          task={node ?? task}
          environmentId={environmentId}
          stopped={asking || node?.escalated === true}
          editable={!readOnly && node?.kind !== "incident"}
          disabled={busy}
          submit={submit}
        />
      ) : null}
      {/* A stop and a paused release each open with a card that says it in full. */}
      {asking || isReleasePaused(task) ? null : (
        <ProgressLine task={task} blockers={props.waitingBlockers} />
      )}
      {warning ? (
        <Text className="px-1 text-xs font-t3-medium text-adaptive-amber-700-300">
          {warning.label}
        </Text>
      ) : null}
      {asking ? (
        <FactoryDecisionCard
          key={taskStopKey(task)}
          task={task}
          environmentId={environmentId}
          readOnly={readOnly || !!props.teammate}
          busy={busy}
          submit={submit}
          onOpenChat={openChat}
        />
      ) : null}
      {!readOnly && task.state === "done" ? <ReopenLineupTurn key={task.id} {...props} /> : null}
      {task.state === "waiting_release" ? (
        task.waitOnTasks?.length ? (
          <View className="gap-2 px-1">
            <Text className="text-sm font-t3-bold">{gt`Waiting for all tasks to finish`}</Text>
            {task.waitOnTasks.map((id) => {
              const title = props.findTitle?.(id);
              const { onPickTask } = props;
              return title && onPickTask ? (
                <Pressable
                  key={id}
                  accessibilityRole="button"
                  accessibilityLabel={`Open task: ${title}`}
                  className="min-h-[44px] flex-row items-center gap-2 rounded-xl bg-secondary px-3 py-2 active:opacity-60"
                  onPress={() => onPickTask(id)}
                >
                  <Text numberOfLines={2} className="min-w-0 flex-1 text-sm">
                    {title}
                  </Text>
                  <SymbolView
                    name="chevron.right"
                    size={11}
                    tintColorClassName="accent-foreground-muted"
                  />
                </Pressable>
              ) : (
                <Text key={id} selectable className="text-sm">
                  {title ?? id}
                </Text>
              );
            })}
          </View>
        ) : (
          <Shipping task={task} />
        )
      ) : task.state === "sleeping" ? (
        <View className="gap-2.5 rounded-2xl border border-border bg-card p-3.5">
          {task.sleepUntil ? <SleepCountdown until={task.sleepUntil} /> : null}
          {task.sleepReason ? (
            <Text selectable className="text-sm leading-5">
              {task.sleepReason}
            </Text>
          ) : null}
          {!readOnly ? (
            <Button
              label={gt`Wake now`}
              tone="primary"
              fullWidth
              loading={busy}
              onPress={() => void submit({ environmentId, action: "wake_task", taskId: task.id })}
            />
          ) : null}
        </View>
      ) : null}
      {!readOnly && canInterruptWait(task) ? (
        <Button
          fullWidth
          label={gt`Resume turn`}
          tone="primary"
          loading={busy}
          onPress={() =>
            void submit({
              environmentId,
              action: "intervene_task",
              taskId: task.id,
              interveneAction: "reopen_turn",
              reason: "Resumed from mobile",
              reuse_thread: true,
            })
          }
        />
      ) : null}
      {readOnly ? null : <ReopenTurn key={`reopen:${task.id}`} {...props} />}
      <TaskAgentGraph
        key={`graph:${task.id}`}
        task={task}
        environmentId={environmentId}
        upstream={links?.upstream}
        downstream={links?.downstream}
        chat={props.chat}
        onOpenChat={onOpen}
        onPickTask={props.onPickTask}
      />
      {task.state === "ready" || task.state === "unstarted" ? (
        <View className="gap-2 px-1">
          <StarterMeta task={task} />
          <Text className="text-sm font-t3-bold">{gt`Brief`}</Text>
          {task.brief?.trim() ? (
            <TaskMarkdown text={task.brief.trim()} {...markdown} />
          ) : (
            <Text className="text-[15px] leading-5">
              {node?.detailLoaded === false ? "The brief has not loaded yet." : gt`No brief yet.`}
            </Text>
          )}
          {task.acceptance ? (
            <>
              <Text className="text-sm font-t3-bold">{gt`Acceptance criteria`}</Text>
              <TaskMarkdown text={task.acceptance} {...markdown} />
            </>
          ) : null}
        </View>
      ) : null}
      {task.inactiveReason ? (
        <Text className="px-1 text-sm text-foreground-muted">{task.inactiveReason}</Text>
      ) : null}
      <TurnLog
        key={`log:${task.id}`}
        task={task}
        environmentId={environmentId}
        chat={props.chat}
        onOpen={onOpen}
      />
      {!readOnly ? <FollowUpTurn key={task.id + evictionAction(task)} {...props} /> : null}
    </View>
  );
}

/** What the emergency behind a task looks like now, and the chats working it that are not open. */
function EmergencyContext({
  task,
  environmentId,
  incident,
  chat,
  onOpen,
}: Pick<DetailsProps, "task" | "environmentId" | "chat" | "onOpen"> & {
  incident: FleetIncident | undefined;
}) {
  const servers = useAtomValue(focusEnvironment.servers);
  const badge = incident
    ? incidentLivePhase(incident.incident)
    : // The phase reads only fields a partial run may leave out.
      taskEmergencyLivePhase(task);
  const roleLabel = useEmergencyThreadDisplay(chat ?? null)?.roleLabel;
  const lead = incident ? null : latestWorkChat(task, environmentId);
  const jumps = incident
    ? incidentContextChatLinks(incident, chat, servers)
    : lead && (!chat || scopedThreadKey(lead) !== scopedThreadKey(chat))
      ? [{ kind: "lead" as const, label: "Lead Chat", ref: lead }]
      : [];
  const alarmState = incident ? incident.incident.alarmState : task.alarmState;
  return (
    <View className={cn("gap-1.5 px-3 py-2.5", emergencySurface(badge, alarmState === "firing"))}>
      <View className="flex-row flex-wrap items-center gap-2">
        <EmergencyPhasePill badge={badge} />
        {roleLabel ? <EmergencyRolePill label={roleLabel} /> : null}
        {incident ? <IncidentFacts hideCustomerCount incident={incident.incident} /> : null}
      </View>
      {incident && incident.incident.id !== task.id ? (
        <Text numberOfLines={2} className="text-sm text-foreground">
          {cleanEmergencyTitle(incident.incident.title)}
        </Text>
      ) : null}
      {incident ? <IncidentCustomers incident={incident.incident} /> : null}
      {jumps.length ? (
        <View className="flex-row flex-wrap gap-x-2">
          {jumps.map(({ kind, label, ref }) => (
            <PillButton
              key={kind}
              label={label}
              icon={kind === "lead" ? "bubble.left" : "hammer"}
              onPress={() => onOpen(ref)}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** The few things a person does to a task from its chat, in one row under its name. */
function QuickActions({
  task,
  node,
  owner,
  primaryOwner,
  humanSeats,
  environmentId,
  readOnly,
  busy,
  submit,
  onOpenFactory,
  onOpenRoom,
}: Pick<DetailsProps, "task" | "environmentId" | "readOnly" | "busy" | "submit"> & {
  node: Task | undefined;
  owner: string | null;
  primaryOwner: string | undefined;
  /** The Factory launches autonomous work itself, so the lineup seats a person's focus only. */
  humanSeats: boolean;
  onOpenFactory: () => void;
  /** Set only for a task working an emergency. */
  onOpenRoom: (() => void) | undefined;
}) {
  const { roster, add, remove } = useFactoryLineup(environmentId);
  const seat =
    node && !readOnly && lineupCandidate(node, primaryOwner, humanSeats)
      ? lineupState(node, roster)
      : null;
  const key = taskRosterKey(task.id);
  const finishable =
    node &&
    !owner &&
    !readOnly &&
    task.state !== "done" &&
    task.state !== "parked" &&
    task.state !== "trashed";
  return (
    <View className="flex-row flex-wrap gap-x-2">
      {onOpenRoom ? (
        <PillButton label="War Room" icon="exclamationmark.shield" onPress={onOpenRoom} />
      ) : null}
      {seat ? (
        <PillButton
          label={
            seat === "in"
              ? "In lineup"
              : seat === "add"
                ? "Lineup"
                : `Lineup full (${roster.filled}/${roster.size})`
          }
          accessibilityLabel={
            seat === "in" ? "Remove from lineup" : seat === "add" ? "Add to lineup" : "Lineup full"
          }
          icon={seat === "in" ? "checkmark" : "plus"}
          tone={seat === "in" ? "member" : "neutral"}
          selected={seat === "in"}
          disabled={seat === "full"}
          onPress={() => (seat === "in" ? remove(key) : add(key))}
        />
      ) : null}
      {finishable ? (
        <PillButton
          label="Mark done"
          icon="checkmark.circle"
          disabled={busy}
          onPress={() =>
            void submit({
              environmentId,
              nodeId: task.id,
              action: "done",
              ...(typeof node.revision === "number" ? { expectedRevision: node.revision } : {}),
            })
          }
        />
      ) : null}
      {node && !owner && !readOnly && task.state === "parked" ? (
        <PillButton
          label="Unpark"
          icon="play.fill"
          disabled={busy}
          onPress={() =>
            void submit({
              environmentId,
              nodeId: task.id,
              action: "unpark",
              ...(typeof node.revision === "number" ? { expectedRevision: node.revision } : {}),
            })
          }
        />
      ) : null}
      <PillButton label="Open in Factory" icon="arrow.triangle.branch" onPress={onOpenFactory} />
    </View>
  );
}

/** The row the sheet opened from, with the history only the full task has. The newer one leads. */
function freshestRun(summary: FactoryRun, full: FactoryRun | null): FactoryRun {
  if (!full) return summary;
  if (
    typeof summary.revision !== "number" ||
    typeof full.revision !== "number" ||
    summary.revision <= full.revision
  )
    return full;
  const turns =
    (full.turns?.length ?? 0) > (summary.turns?.length ?? 0) ? full.turns : summary.turns;
  return { ...full, ...summary, ...(turns && { turns }) };
}

export function FactoryTaskSheet({
  task: summary,
  environmentId,
  chat,
  onClose,
  onOpen,
}: LocatedRun & {
  /** The chat the sheet opens over, which the graph marks. */
  chat?: ScopedThreadRef | undefined;
  onClose: () => void;
  onOpen?: ((ref: ScopedThreadRef) => void) | undefined;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const open = useOpenLinkedThread();
  const action = useFactoryAction(environmentId);
  const servers = useAtomValue(focusEnvironment.servers);
  const needsDetail = needsRunDetail(summary);
  const query = useEnvironmentQuery(
    needsDetail
      ? focusEnvironment.getTask({ environmentId, input: { environmentId, nodeId: summary.id } })
      : null,
  );
  const page = useEnvironmentQuery(focusEnvironment.graph({ environmentId })).data;
  const index = page ? getCachedGraphIndex(page) : null;
  const listed = index?.tasks.get(summary.id);
  const fetched = query.data?.node;
  const node = listed && fetched ? mergeTaskDetail(listed, fetched) : (listed ?? fetched);
  const task = freshestRun(summary, fetched && node ? nodeRun(node) : null);
  const owner = node && index ? teammate(node, index) : null;
  const blockers = node && index ? taskBlockers(node, index) : [];
  // The same test as the full details on the Factory page, so neither offers what the other refuses.
  const readOnly = graphReadOnly(!action.readOnly, page) || !!owner;
  const incident = chat
    ? findIncidentForTaskOrThread(servers, task.id, chat)
    : findIncidentByRef(fleetAllIncidents(servers), task.id);
  const emergency = !!incident || task.isEmergency === true;
  const openThread = (ref: ScopedThreadRef) => {
    onClose();
    (onOpen ?? open)(ref);
  };
  const openFactory = (nodeId: string) => {
    onClose();
    navigation.navigate("TaskGraph", { environmentId, nodeId, explicit: true });
  };
  return (
    <Sheet title={gt`Factory`} onClose={onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-3.5 px-4 pt-3 pb-10"
      >
        <View className="gap-1.5 px-1">
          <Text selectable className="text-lg leading-6 font-t3-bold">
            {emergency ? cleanEmergencyTitle(task.title) : task.title}
          </Text>
          <QuickActions
            task={task}
            node={node}
            owner={owner}
            primaryOwner={page?.primaryOwner}
            humanSeats={!!page?.factoryHealth}
            environmentId={environmentId}
            readOnly={readOnly}
            busy={action.busy}
            submit={action.submit}
            onOpenFactory={() => openFactory(task.id)}
            onOpenRoom={
              emergency
                ? () => {
                    onClose();
                    navigation.navigate("CustomerWatch", {
                      incidentId: incident?.incident.id ?? task.id,
                    });
                  }
                : undefined
            }
          />
        </View>
        {emergency ? (
          <EmergencyContext
            task={task}
            environmentId={environmentId}
            incident={incident}
            chat={chat}
            onOpen={openThread}
          />
        ) : null}
        <FactoryTaskDetails
          busy={action.busy}
          readOnly={readOnly}
          environmentId={environmentId}
          task={task}
          node={node}
          teammate={owner}
          findTitle={(id) => {
            const other = index?.tasks.get(id);
            return other && landmark(other);
          }}
          links={
            node && index ? taskNeighbors(node, (id) => index.tasks.get(id), blockers) : undefined
          }
          waitingBlockers={
            node && isDependencyWaitingTask(node, blockers.length) ? blockers.length : undefined
          }
          chat={chat}
          onPickTask={openFactory}
          submit={async (input) => {
            const success = await action.submit(input);
            if (!success) return false;
            // A new turn is worth watching from Factory. Everything else reads fine right here.
            if (input.action === "reopen_in_lineup" || input.action === "intervene_task")
              openFactory(task.id);
            else if (needsDetail) query.refresh();
            return true;
          }}
          onOpen={openThread}
        />
        {query.isPending && !fetched ? (
          <Text className="px-1 text-sm text-foreground-muted">{gt`Loading turns…`}</Text>
        ) : null}
        {query.error ? <Button label={gt`Retry loading turns`} onPress={query.refresh} /> : null}
      </ScrollView>
    </Sheet>
  );
}
