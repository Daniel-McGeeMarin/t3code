// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import {
  formatDigestItemManagerPrompt,
  formatDigestManagerPrompt,
} from "@t3tools/client-runtime/state/factory-board";
import { focusTime } from "@t3tools/client-runtime/state/focus";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  FactoryDigest,
  FactoryDigestFlow,
  FactoryDigestMess,
  FactoryDigestOp,
  FactoryDigestShipped,
} from "@t3tools/contracts/factory";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useDeadlinePassed } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";
import { PullRequestLink } from "./FactoryTurns";

const COPY_FEEDBACK_DURATION_MS = 1200;

const windows = [
  { value: 24, label: "24h", accessibilityLabel: "Last 24 hours" },
  { value: 72, label: "72h", accessibilityLabel: "Last 72 hours" },
  { value: 168, label: "7d", accessibilityLabel: "Last 7 days" },
] as const;
type WindowHours = (typeof windows)[number]["value"];

const messKindName: Record<FactoryDigestMess["kind"], string> = {
  mess_report: "Mess Report",
  release_rollback: "Release Rollback",
  evict_main: "Reverted from Main",
  emergency: "Emergency",
};

interface DigestActions {
  readonly environmentId: EnvironmentId;
  readonly askDisabled: boolean;
  /** Puts a draft in the Factory Manager chat. It never sends. */
  readonly onAskManager: (draft: string) => void;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
}

const outcomeName = (outcome: string) => {
  const words = outcome.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const counted = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

function Tag({ label, className }: { label: string; className?: string }) {
  return (
    <Text
      numberOfLines={1}
      className={cn(
        "max-w-full shrink overflow-hidden rounded bg-subtle-strong px-1.5 py-px text-[11px] leading-[15px] font-t3-medium text-foreground-muted",
        className,
      )}
    >
      {label}
    </Text>
  );
}

function TaskTags({
  item,
  outcome = false,
}: {
  item: FactoryDigestShipped | FactoryDigestOp;
  outcome?: boolean;
}) {
  return (
    <View className="flex-row flex-wrap items-center gap-1.5">
      {outcome ? (
        <Tag
          label={outcomeName(item.doneOutcome)}
          className="bg-adaptive-blue-600-400/15 text-adaptive-blue-600-400"
        />
      ) : null}
      <Tag
        label={item.priority.toUpperCase()}
        className={
          item.priority === "p0"
            ? "bg-adaptive-rose-600-400/15 text-adaptive-rose-600-400"
            : item.priority === "p1"
              ? "bg-adaptive-amber-700-300/15 text-adaptive-amber-700-300"
              : ""
        }
      />
      {item.repo ? <Tag label={item.repo} /> : null}
      {item.lane ? <Tag label={item.lane} /> : null}
    </View>
  );
}

function ItemActions({
  item,
  actions,
}: {
  item: {
    readonly title: string;
    readonly threadId: ThreadId | null;
    readonly prUrl?: string | null;
    readonly prNumber?: number | null;
  } & (FactoryDigestMess | FactoryDigestShipped | FactoryDigestOp);
  actions: DigestActions;
}) {
  const { threadId } = item;
  return (
    <View className="flex-row flex-wrap items-center gap-2 pt-1">
      <PullRequestLink task={{ prUrl: item.prUrl ?? null, prNumber: item.prNumber ?? null }} />
      {threadId ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open chat for ${item.title}`}
          className="min-h-[44px] flex-row items-center gap-2 rounded-xl bg-secondary px-3 active:opacity-60"
          onPress={() => actions.onOpenThread({ environmentId: actions.environmentId, threadId })}
        >
          <SymbolView name="bubble.left" size={14} tintColorClassName="accent-foreground" />
          <Text className="text-sm font-t3-medium">Open chat</Text>
        </Pressable>
      ) : null}
      <Button
        size="compact"
        icon="person.crop.circle"
        label="Ask Factory Manager"
        accessibilityLabel={`Ask Factory Manager about ${item.title}`}
        disabled={actions.askDisabled}
        onPress={() => actions.onAskManager(formatDigestItemManagerPrompt(item))}
      />
    </View>
  );
}

function MessBanner({
  messes,
  actions,
}: {
  messes: readonly FactoryDigestMess[];
  actions: DigestActions;
}) {
  return (
    <View
      accessibilityRole="alert"
      className="gap-3 rounded-2xl border-2 border-danger-foreground/60 bg-danger-foreground/10 p-3"
    >
      <View className="flex-row items-center gap-2">
        <SymbolView
          name="exclamationmark.triangle"
          size={20}
          tintColorClassName="accent-danger-foreground"
        />
        <Text accessibilityRole="header" className="text-base font-t3-bold text-danger-foreground">
          {counted(messes.length, "mess needs attention", "messes need attention")}
        </Text>
      </View>
      {messes.map((mess) => {
        // A rollback stopped the damage, so it reads amber beside a mess that is still open.
        const amber = mess.kind === "release_rollback" || mess.kind === "evict_main";
        const broke = mess.whatBroke ?? mess.messSummary;
        return (
          <View
            key={[mess.kind, mess.taskId ?? mess.prUrl ?? mess.title, mess.occurredAt].join(":")}
            className="gap-1.5 border-t border-danger-foreground/25 pt-3"
          >
            <View className="flex-row flex-wrap items-center gap-1.5">
              <Tag
                label={messKindName[mess.kind]}
                className={
                  amber
                    ? "bg-adaptive-amber-700-300/20 text-adaptive-amber-700-300"
                    : "bg-danger-foreground/20 text-danger-foreground"
                }
              />
              {mess.repo ? <Tag label={mess.repo} /> : null}
              <Text className="text-xs tabular-nums text-foreground-muted">
                {focusTime(mess.occurredAt, true)}
              </Text>
            </View>
            <Text selectable className="text-[15px] leading-5 font-t3-bold">
              {mess.title}
            </Text>
            {broke ? (
              <Text selectable className="text-sm leading-5">
                {broke}
              </Text>
            ) : null}
            {mess.blastRadius ? (
              <Text selectable className="text-sm leading-5">
                <Text className="font-t3-bold">Blast radius · </Text>
                {mess.blastRadius}
              </Text>
            ) : null}
            <ItemActions item={mess} actions={actions} />
          </View>
        );
      })}
    </View>
  );
}

function FlowStat({
  dot,
  label,
  value,
  children,
}: {
  dot: string;
  label: string;
  value: number;
  children?: ReactNode;
}) {
  return (
    <View className="gap-0.5">
      <View className="flex-row items-center gap-2">
        <View className={cn("size-2.5 rounded-full", dot)} />
        <Text className="min-w-0 flex-1 text-sm">{label}</Text>
        <Text className="text-base font-t3-bold tabular-nums">{Math.round(value)}%</Text>
      </View>
      {children}
    </View>
  );
}

function FlowCard({ flow }: { flow: FactoryDigestFlow }) {
  const segments = [
    { key: "active", share: flow.activePct, className: "bg-adaptive-emerald-700-300" },
    { key: "necessary", share: flow.necessaryHumanWaitPct, className: "bg-adaptive-blue-600-400" },
    { key: "avoidable", share: flow.avoidableHumanWaitPct, className: "bg-adaptive-amber-700-300" },
    { key: "other", share: flow.otherWaitPct, className: "bg-foreground-muted/50" },
  ];
  const { necessary, avoidable } = flow.humanPauses;
  return (
    <View className="gap-3 rounded-2xl border border-border bg-card p-3">
      <Text accessibilityRole="header" className="text-base font-t3-bold">
        Flow Efficiency
      </Text>
      {flow.totalTrackedSeconds > 0 ? (
        <>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            className="h-3 flex-row gap-0.5 overflow-hidden rounded-full bg-secondary"
          >
            {segments.map(({ key, share, className }) =>
              share > 0 ? <View key={key} className={className} style={{ flex: share }} /> : null,
            )}
          </View>
          <FlowStat dot="bg-adaptive-emerald-700-300" label="Active" value={flow.activePct} />
          <FlowStat
            dot="bg-adaptive-blue-600-400"
            label="Human Wait"
            value={flow.necessaryHumanWaitPct + flow.avoidableHumanWaitPct}
          >
            <Text className="pl-[18px] text-xs tabular-nums text-foreground-muted">
              {`Necessary ${Math.round(flow.necessaryHumanWaitPct)}% · ${counted(necessary, "pause")}`}
            </Text>
            <Text
              className={cn(
                "pl-[18px] text-xs tabular-nums text-foreground-muted",
                avoidable > 0 && "font-t3-medium text-adaptive-amber-700-300",
              )}
            >
              {`Avoidable ${Math.round(flow.avoidableHumanWaitPct)}% · ${counted(avoidable, "pause")}`}
            </Text>
          </FlowStat>
          <FlowStat dot="bg-foreground-muted/50" label="Other Wait" value={flow.otherWaitPct} />
        </>
      ) : (
        <Text className="text-sm text-foreground-muted">No tracked time in this window.</Text>
      )}
    </View>
  );
}

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  if (!count) return null;
  return (
    <View className="gap-2">
      <Text accessibilityRole="header" className="text-base font-t3-bold">
        {title} <Text className="text-sm tabular-nums text-foreground-muted">{count}</Text>
      </Text>
      {children}
    </View>
  );
}

function ItemCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View className="gap-1.5 rounded-2xl border border-border bg-card p-3">
      <Text selectable className="text-[15px] leading-5 font-t3-bold">
        {title}
      </Text>
      {children}
    </View>
  );
}

function StructuredDigest({ digest, actions }: { digest: FactoryDigest; actions: DigestActions }) {
  const { messesAndAlerts, shipped, completedOps, glanceTelemetry: glance } = digest;
  return (
    <>
      {messesAndAlerts.length ? <MessBanner messes={messesAndAlerts} actions={actions} /> : null}
      <FlowCard flow={digest.flowEfficiency} />
      {!messesAndAlerts.length && !shipped.length && !completedOps.length ? (
        <Text className="py-6 text-center text-sm text-foreground-muted">
          Nothing broke, shipped or finished in this window.
        </Text>
      ) : null}
      <Section title="Shipped & Verified" count={shipped.length}>
        {shipped.map((item) => (
          <ItemCard key={item.taskId} title={item.title}>
            <TaskTags item={item} />
            <Text className="text-xs tabular-nums text-foreground-muted">
              {[
                counted(item.turnsTotal, "turn"),
                counted(item.reviewRounds, "review round"),
                focusTime(item.doneAt, true),
              ].join(" · ")}
            </Text>
            <ItemActions item={item} actions={actions} />
          </ItemCard>
        ))}
      </Section>
      <Section title="Completed Ops / Investigations" count={completedOps.length}>
        {completedOps.map((item) => (
          <ItemCard key={item.taskId} title={item.title}>
            <TaskTags item={item} outcome />
            {item.doneReason ? (
              <Text selectable className="text-sm leading-5">
                {item.doneReason}
              </Text>
            ) : null}
            <Text className="text-xs tabular-nums text-foreground-muted">
              {`${counted(item.turnsTotal, "turn")} · ${focusTime(item.doneAt, true)}`}
            </Text>
            <ItemActions item={item} actions={actions} />
          </ItemCard>
        ))}
      </Section>
      <Text numberOfLines={1} className="text-xs tabular-nums text-foreground-muted">
        {`Stage-1 Glance: ${glance.count} classified · p50 ${glance.p50Seconds === null ? "–" : `${Math.round(glance.p50Seconds)}s`} · ${glance.escalatedCount} escalated`}
      </Text>
    </>
  );
}

function CopyDigestButton({ text }: { text: string }) {
  const [copiedAtMs, setCopiedAtMs] = useState<number | null>(null);
  const feedbackEnded = useDeadlinePassed(
    copiedAtMs === null ? null : copiedAtMs + COPY_FEEDBACK_DURATION_MS,
  );
  const copied = copiedAtMs !== null && !feedbackEnded;
  return (
    <Button
      size="compact"
      icon={copied ? "checkmark" : "doc.on.doc"}
      label={copied ? "Copied" : "Copy text"}
      disabled={!text}
      onPress={async () => {
        if (await tryCopyTextWithHaptic(text, { target: "factory digest" }))
          setCopiedAtMs(Date.now());
        else Dialog.alert("Could not copy", "Try again.");
      }}
    />
  );
}

/** What broke, shipped and finished lately, and where the time went. */
export function FactoryDigestView({
  environmentId,
  askBusy = false,
  askDisabled = false,
  onAskManager,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  /** The Factory Manager chat is still loading or starting. */
  readonly askBusy?: boolean;
  readonly askDisabled?: boolean;
  readonly onAskManager: (draft: string) => void;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
}) {
  const insets = useSafeAreaInsets();
  const [windowHours, setWindowHours] = useState<WindowHours>(24);
  const [asText, setAsText] = useState(false);
  const query = useEnvironmentQuery(
    focusEnvironment.digest({ environmentId, input: { windowHours } }),
  );
  const digest = query.data;
  const actions: DigestActions = {
    environmentId,
    askDisabled: askDisabled || askBusy,
    onAskManager,
    onOpenThread,
  };
  return (
    <ScrollView
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      refreshControl={
        <RefreshControl refreshing={digest !== null && query.isPending} onRefresh={query.refresh} />
      }
    >
      <View className="gap-4 p-4">
        <SegmentedControl options={windows} selected={windowHours} onSelect={setWindowHours} />
        {digest ? (
          <>
            <View className="gap-2">
              <Button
                fullWidth
                tone="primary"
                icon="person.crop.circle"
                label="Ask Factory Manager"
                accessibilityHint="Adds this digest to the Factory Manager chat as a draft"
                loading={askBusy}
                disabled={askDisabled}
                onPress={() => onAskManager(formatDigestManagerPrompt(digest))}
              />
              <View className="flex-row flex-wrap gap-2">
                <Button
                  size="compact"
                  icon={asText ? "list.bullet.indent" : "text.alignleft"}
                  label={asText ? "View as cards" : "View as text"}
                  onPress={() => setAsText(!asText)}
                />
                <CopyDigestButton text={digest.plainText} />
              </View>
            </View>
            {query.error ? (
              <View className="gap-2">
                <Text accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">
                  {`Couldn’t refresh the digest. ${query.error}`}
                </Text>
                <Button size="compact" label="Retry" onPress={query.refresh} />
              </View>
            ) : null}
            {asText ? (
              <View className="rounded-2xl border border-border bg-card p-3">
                <Text selectable className="font-mono text-xs leading-5 text-foreground">
                  {digest.plainText.trim() || "This digest is empty."}
                </Text>
              </View>
            ) : (
              <StructuredDigest digest={digest} actions={actions} />
            )}
          </>
        ) : query.error ? (
          <View className="items-center gap-3 py-10">
            <Text accessibilityLiveRegion="polite" className="text-center text-foreground-muted">
              {query.error}
            </Text>
            <Button label="Retry" onPress={query.refresh} />
          </View>
        ) : (
          <View className="items-center gap-3 py-10">
            <AppActivityIndicator />
            <Text className="text-center text-foreground-muted">Loading the digest…</Text>
          </View>
        )}
      </View>
    </ScrollView>
  );
}
