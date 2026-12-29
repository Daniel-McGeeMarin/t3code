// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  activeTurn,
  deliveryPipelineSteps,
  deliveryPrLink,
  deliveryStageElapsed,
  evictionAction,
  isParkablePlanTask,
  isReleasePaused,
  orderedTurns,
  releasePauseReason,
  remainingMs,
  replyAction,
  starterTurnName,
  turnEndingName,
  turnsAlert,
  waitTargetName,
  type DeliveryPipelineStep,
} from "@t3tools/client-runtime/state/factory-board";
import { focusTime } from "@t3tools/client-runtime/state/focus";
import { watchClock } from "@t3tools/client-runtime/state/war-room";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { cn } from "../../lib/cn";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";
import {
  needsRunDetail,
  nodeRun,
  runLabel,
  turnDestination,
  type FactoryRun,
  type LocatedRun,
} from "./factoryRun";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { useFactoryAction } from "./useFactoryAction";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { useVisibleSecondClock } from "./use-visible-second-clock";

export function TurnProgress({
  task,
  onPress,
  waitingBlockers,
}: {
  task: FactoryRun;
  onPress?: () => void;
  /** Open blockers for a healthy dependency wait, replacing generic "Ready"/"Not started" copy. */
  waitingBlockers?: number | undefined;
}) {
  const gt = useGT();
  const current = activeTurn(task);
  const ticks = orderedTurns(task).slice(-6);
  const waiting = !!waitingBlockers && waitingBlockers > 0;
  const label = runLabel(task, waitingBlockers);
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
        <View className="flex-row items-center gap-0.5">
          {ticks.map((turn) => (
            <View
              key={turn.id}
              className={cn(
                "h-2 w-1 rounded-full",
                turn.id === (task.activeAgent?.turnId ?? current?.id)
                  ? "h-3 bg-primary"
                  : turn.state === "ended"
                    ? "bg-adaptive-emerald-700-300"
                    : "bg-foreground-muted/40",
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

function StageElapsed({ at }: { at: string }) {
  const entered = Date.parse(at);
  // The label changes once per whole minute in the stage, so the ticks between are skipped.
  const now = useVisibleSecondClock(true, (ms) => ms - ((ms - entered) % 60_000));
  const elapsed = deliveryStageElapsed(at, now);
  return elapsed ? (
    <Text className="text-xs tabular-nums text-foreground-muted">{`In stage · ${elapsed}`}</Text>
  ) : null;
}

const stepStatusName: Record<DeliveryPipelineStep["status"], string> = {
  completed: "Done",
  active: "In progress",
  paused: "Paused",
  pending: "Not started",
};

function StepMark({ status }: { status: DeliveryPipelineStep["status"] }) {
  if (status === "completed")
    return (
      <SymbolView
        name="checkmark.circle.fill"
        size={18}
        tintColorClassName="accent-adaptive-emerald-700-300"
      />
    );
  if (status === "paused")
    return (
      <SymbolView
        name="exclamationmark.triangle"
        size={17}
        tintColorClassName="accent-adaptive-amber-700-300"
      />
    );
  if (status === "active")
    return (
      <View className="size-[18px] items-center justify-center rounded-full border-2 border-primary">
        <View className="size-2 rounded-full bg-primary" />
      </View>
    );
  return <View className="size-3.5 rounded-full border-2 border-foreground-muted/40" />;
}

/** The five shipping steps, top to bottom so the current one has room for its detail. */
function DeliveryPipeline({ task }: { task: FactoryRun }) {
  const steps = deliveryPipelineSteps(task);
  // Without a delivery signal every step is pending, which says nothing the target line doesn't.
  if (steps.every((step) => step.status === "pending")) return null;
  const enteredAt = task.delivery?.stageEnteredAt;
  // A paused release holds its clock on the paused step, not on the dev step still rolling.
  const current =
    steps.find((step) => step.status === "paused") ??
    steps.find((step) => step.status === "active");
  return (
    <View className="pt-1">
      {steps.map((step, index) => {
        const last = index === steps.length - 1;
        return (
          <View
            key={step.key}
            className={cn(
              "flex-row gap-3",
              step.beyondTarget && step.status === "pending" && "opacity-50",
            )}
          >
            <View className="w-5 items-center">
              <View className="h-5 items-center justify-center">
                <StepMark status={step.status} />
              </View>
              {last ? null : (
                <View
                  className={cn(
                    "w-0.5 flex-1 rounded-full",
                    step.status === "completed" ? "bg-adaptive-emerald-700-300" : "bg-border",
                  )}
                />
              )}
            </View>
            <View className={cn("min-w-0 flex-1", !last && "pb-3")}>
              <View className="min-h-5 flex-row flex-wrap items-center justify-between gap-x-2">
                <Text
                  accessibilityLabel={`${step.label}, ${stepStatusName[step.status]}`}
                  className={cn(
                    "text-sm",
                    step.status === "active" && "font-t3-bold text-primary-text",
                    step.status === "paused" && "font-t3-bold text-adaptive-amber-700-300",
                    step.status === "pending" && "text-foreground-muted",
                  )}
                >
                  {step.label}
                </Text>
                {step === current && enteredAt ? <StageElapsed at={enteredAt} /> : null}
              </View>
              {step.status === "active" && step.detail ? (
                <Text className="text-xs text-foreground-muted">{step.detail}</Text>
              ) : null}
            </View>
          </View>
        );
      })}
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
      {[...checks].slice(0, shownFailedChecks).map(([key, check]) => {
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
        <Text className="pt-1 text-xs text-foreground-muted">{`+${hidden} more`}</Text>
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
  readonly submit: ReturnType<typeof useFactoryAction>["submit"];
  readonly onOpen: (ref: ScopedThreadRef) => void;
  readonly waitingBlockers?: number | undefined;
}

function MessReport({ task }: { task: FactoryRun }) {
  const broke = task.whatBroke ?? task.messSummary;
  return (
    <View
      accessibilityRole="alert"
      className="gap-2 rounded-xl border border-danger-foreground/40 bg-danger-foreground/10 p-3"
    >
      <View className="flex-row items-center gap-2">
        <SymbolView
          name="exclamationmark.triangle"
          size={17}
          tintColorClassName="accent-danger-foreground"
        />
        <Text className="text-sm font-t3-bold text-danger-foreground">Mess Report</Text>
      </View>
      {broke ? (
        <View className="gap-0.5">
          <Text className="text-xs font-t3-medium text-foreground-muted">What broke</Text>
          <Text selectable className="text-sm leading-5">
            {broke}
          </Text>
        </View>
      ) : null}
      {task.blastRadius ? (
        <View className="gap-0.5">
          <Text className="text-xs font-t3-medium text-foreground-muted">Blast radius</Text>
          <Text selectable className="text-sm leading-5">
            {task.blastRadius}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function FactoryQuestion({ task, environmentId, readOnly, busy, submit }: DetailsProps) {
  const gt = useGT();
  const [text, setText] = useState("");
  const reply = async (option?: string) => {
    const input = replyAction(environmentId, task.id, { option, text });
    if (input && (await submit(input))) setText("");
  };
  return (
    <View className="gap-2">
      {task.pauseKind === "mess_report" ? <MessReport task={task} /> : null}
      <Text selectable className="text-base font-t3-medium">
        {task.humanQuestion || gt`The agent is waiting on your answer.`}
      </Text>
      {task.humanRecommended ? (
        <Text selectable className="text-sm text-adaptive-amber-700-300">
          {gt`Recommended · ${{ answer: task.humanRecommended }}`}
        </Text>
      ) : null}
      {!readOnly ? (
        <AppTextInput
          accessibilityLabel={gt`Reply to the agent`}
          placeholder={gt`Reply to the agent`}
          value={text}
          onChangeText={setText}
          editable={!busy}
          multiline
        />
      ) : null}
      {task.humanOptions?.map((option) => (
        <Button
          key={option}
          label={option}
          fullWidth
          disabled={busy || readOnly}
          tone={option === task.humanRecommended ? "primary" : "secondary"}
          onPress={() => void reply(option)}
        />
      ))}
      {!readOnly && (text.trim() || !task.humanOptions?.length) ? (
        <Button
          label={gt`Send reply`}
          fullWidth
          disabled={busy || !text.trim()}
          onPress={() => void reply()}
        />
      ) : null}
      {!readOnly && isParkablePlanTask(task) ? (
        <Button
          label="Park plan"
          tone="secondary"
          fullWidth
          disabled={busy}
          onPress={() =>
            void submit({
              environmentId,
              nodeId: task.id,
              action: "park",
              ...(typeof task.revision === "number" ? { expectedRevision: task.revision } : {}),
            })
          }
        />
      ) : null}
    </View>
  );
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

function ReopenLineupTurn({ task, environmentId, busy, submit }: DetailsProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <Button
        fullWidth
        label={gt`New turn + Lineup`}
        tone="primary"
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

export function FactoryTaskDetails(props: DetailsProps) {
  const gt = useGT();
  const { task, environmentId, readOnly, busy, submit, onOpen } = props;
  const turns = [...orderedTurns(task)].reverse();
  const agent = task.activeAgent;
  const warning = turnsAlert(task);
  const wait = task.waitFor;
  const openTurn = (ref: ScopedThreadRef, bookmark?: string | null) => {
    if (bookmark) requestThreadMessageJump(scopedThreadKey(ref), MessageId.make(bookmark));
    onOpen(ref);
  };
  return (
    <View className="gap-3">
      <View className="flex-row flex-wrap items-center gap-2">
        <TurnProgress task={task} waitingBlockers={props.waitingBlockers} />
        {warning ? (
          <Text className="text-xs font-t3-medium text-adaptive-amber-700-300">
            {warning.label}
          </Text>
        ) : null}
      </View>
      {!readOnly && task.state === "done" ? <ReopenLineupTurn key={task.id} {...props} /> : null}
      {!readOnly ? <FollowUpTurn key={task.id + evictionAction(task)} {...props} /> : null}
      {task.state === "waiting_release" && task.waitOnTasks?.length ? (
        <View className="gap-2">
          <Text className="text-base font-t3-bold">{gt`Waiting for all tasks to finish`}</Text>
          {task.waitOnTasks.map((id) => (
            <Text key={id} selectable className="text-sm">
              {id}
            </Text>
          ))}
        </View>
      ) : task.state === "waiting_release" ? (
        <View className="gap-2">
          {isReleasePaused(task) ? <ReleasePausedBanner task={task} /> : null}
          <Text className="text-base font-t3-bold">
            {wait
              ? gt`Target · ${{ target: waitTargetName[wait.target] }}`
              : gt`Waiting on release`}
          </Text>
          <Text className="text-sm tabular-nums text-foreground-muted">
            {task.waitDeadlineAt
              ? gt`Deadline · ${{ time: focusTime(task.waitDeadlineAt, true) }}`
              : wait?.deadlineHours != null
                ? gt`Deadline · ${{ hours: wait.deadlineHours }}h`
                : gt`No deadline set`}
          </Text>
          <DeliveryPipeline task={task} />
          <FailedChecks task={task} />
          <PullRequestLink task={task} />
          {wait?.afterWaitRole || wait?.afterWaitItems?.length ? (
            <Text className="pt-1 text-sm font-t3-bold">
              {wait.afterWaitRole
                ? gt`Next turn · ${{ role: starterTurnName[wait.afterWaitRole] }}`
                : gt`After release`}
            </Text>
          ) : null}
          {wait?.afterWaitItems?.map((item) => (
            <View key={item} className="flex-row items-start gap-2">
              <View className="mt-2 size-1.5 rounded-full bg-foreground-muted" />
              <Text selectable className="flex-1 text-sm leading-5">
                {item}
              </Text>
            </View>
          ))}
        </View>
      ) : task.state === "sleeping" ? (
        <View className="gap-2">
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
              loading={busy}
              onPress={() => void submit({ environmentId, action: "wake_task", taskId: task.id })}
            />
          ) : null}
        </View>
      ) : task.state === "waiting_human" ? (
        <FactoryQuestion key={task.humanQuestion} {...props} />
      ) : task.state === "ready" || task.state === "unstarted" ? (
        <View className="gap-2">
          <Text className="text-sm font-t3-bold">{gt`Brief`}</Text>
          <Text selectable className="text-[15px] leading-5">
            {task.brief?.trim() || gt`No brief yet.`}
          </Text>
          {task.acceptance ? (
            <>
              <Text className="text-sm font-t3-bold">{gt`Acceptance criteria`}</Text>
              <Text selectable className="text-sm leading-5">
                {task.acceptance}
              </Text>
            </>
          ) : null}
        </View>
      ) : null}
      {task.inactiveReason ? (
        <Text className="text-sm text-foreground-muted">{task.inactiveReason}</Text>
      ) : null}
      {agent?.threadId && !turns.some((turn) => turn.id === agent.turnId && turn.threadId) ? (
        <Button
          label={gt`Open active turn`}
          onPress={() => {
            if (agent.threadId)
              openTurn(
                { environmentId: agent.environmentId ?? environmentId, threadId: agent.threadId },
                agent.threadBookmarkMsgId,
              );
          }}
        />
      ) : null}
      {turns.length ? (
        <View>
          <Text accessibilityRole="header" className="pb-1 text-sm font-t3-bold">{gt`Turns`}</Text>
          {turns.map((turn) => {
            const target = turnDestination(turn, environmentId);
            const time = turn.endedAt ?? turn.startedAt;
            const status = turn.ending
              ? turnEndingName[turn.ending]
              : turn.state === "active"
                ? gt`Active`
                : turn.state === "queued"
                  ? gt`Queued`
                  : gt`Ended`;
            return (
              <Pressable
                key={turn.id}
                disabled={!target}
                accessibilityRole={target ? "button" : "text"}
                accessibilityHint={target ? gt`Open this turn in chat` : undefined}
                className="min-h-[52px] flex-row items-center gap-2 border-t border-border py-2 active:bg-secondary"
                onPress={() => {
                  if (target) openTurn(target.ref, target.bookmark);
                }}
              >
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text
                    className={cn(
                      "text-sm font-t3-medium",
                      turn.state === "active" && "text-primary-text",
                    )}
                  >
                    {gt`Turn ${{ number: turn.turnSeq }} · ${{ role: starterTurnName[turn.role] }}`}
                  </Text>
                  <Text className="text-xs tabular-nums text-foreground-muted">
                    {[status, time ? focusTime(time, true) : null, target ? null : gt`No chat`]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                  {turn.brief ? (
                    <Text numberOfLines={target ? 2 : undefined} className="pt-1 text-sm leading-5">
                      {turn.brief}
                    </Text>
                  ) : null}
                </View>
                {target ? (
                  <SymbolView
                    name="chevron.right"
                    size={14}
                    tintColorClassName="accent-foreground-muted"
                  />
                ) : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

export function FactoryTaskSheet({
  task,
  environmentId,
  onClose,
  onOpen,
}: LocatedRun & {
  onClose: () => void;
  onOpen?: ((ref: ScopedThreadRef) => void) | undefined;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const open = useOpenLinkedThread();
  const action = useFactoryAction(environmentId);
  const needsDetail = needsRunDetail(task);
  const query = useEnvironmentQuery(
    needsDetail
      ? focusEnvironment.getTask({ environmentId, input: { environmentId, nodeId: task.id } })
      : null,
  );
  const detail = query.data ? nodeRun(query.data.node) : null;
  return (
    <Sheet title={gt`Factory`} onClose={onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-5 pt-3 pb-10"
      >
        <Text selectable className="text-lg font-t3-bold">
          {task.title}
        </Text>
        <FactoryTaskDetails
          busy={action.busy}
          readOnly={action.readOnly || (needsDetail && !detail)}
          environmentId={environmentId}
          task={detail ?? task}
          submit={async (input) => {
            const success = await action.submit(input);
            if (success) {
              onClose();
              if (input.action === "reopen_in_lineup" || input.action === "intervene_task")
                navigation.navigate("TaskGraph", {
                  environmentId,
                  nodeId: task.id,
                  explicit: true,
                });
            }
            return success;
          }}
          onOpen={(ref) => {
            onClose();
            (onOpen ?? open)(ref);
          }}
        />
        {query.isPending ? (
          <Text className="text-sm text-foreground-muted">{gt`Loading turns…`}</Text>
        ) : null}
        {query.error ? <Button label={gt`Retry loading turns`} onPress={query.refresh} /> : null}
        <Button
          label={gt`Open in Factory`}
          fullWidth
          onPress={() => {
            onClose();
            navigation.navigate("TaskGraph", { environmentId, nodeId: task.id, explicit: true });
          }}
        />
      </ScrollView>
    </Sheet>
  );
}
