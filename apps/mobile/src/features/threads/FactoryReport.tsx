// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import {
  deliveryStageElapsed,
  formatDigestItemManagerPrompt,
} from "@t3tools/client-runtime/state/factory-board";
import { focusTime } from "@t3tools/client-runtime/state/focus";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  FactoryDigestFlow,
  FactoryDigestMess,
  FactoryDigestOp,
  FactoryDigestShipped,
} from "@t3tools/contracts/factory";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { toneText, toneTint } from "./factoryLook";

const windows = [
  { value: 24, label: "24h", accessibilityLabel: "Last 24 hours", spoken: "24 hours" },
  { value: 72, label: "72h", accessibilityLabel: "Last 72 hours", spoken: "72 hours" },
  { value: 168, label: "7d", accessibilityLabel: "Last 7 days", spoken: "7 days" },
] as const;
export type ReportWindow = (typeof windows)[number]["value"];
export const reportWindow = (hours: ReportWindow) =>
  windows.find((window) => window.value === hours)!;

export function ReportWindowControl({
  value,
  onChange,
  compact = false,
}: {
  value: ReportWindow;
  onChange: (hours: ReportWindow) => void;
  compact?: boolean;
}) {
  return (
    <SegmentedControl
      {...(compact ? { className: "ml-auto w-[156px]", size: "compact" as const } : {})}
      options={windows}
      selected={value}
      onSelect={onChange}
    />
  );
}

const messName: Record<FactoryDigestMess["kind"], string> = {
  mess_report: "Mess report",
  release_rollback: "Release rollback",
  evict_main: "Reverted from main",
  emergency: "Emergency",
};
const outcomeName = (outcome: string) =>
  outcome.charAt(0).toUpperCase() + outcome.slice(1).replaceAll("_", " ");
export const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

type DigestItem = FactoryDigestMess | FactoryDigestShipped | FactoryDigestOp;
interface RowLinks {
  /** A summary on another screen says how long ago instead of when. */
  readonly now?: number | undefined;
  readonly openChat: (threadId: ThreadId) => void;
  /** Absent where a report is only a summary and the full one is a tap away. */
  readonly ask?: { readonly disabled: boolean; readonly draft: (text: string) => void } | undefined;
}

/** One line of a report. The row opens its chat, and its pull request has its own target. */
function ReportRow({
  item,
  icon,
  tint,
  at,
  meta,
  children,
  now,
  openChat,
  ask,
}: RowLinks & {
  item: DigestItem;
  icon: AppSymbolName;
  tint: string;
  at: string;
  meta: ReactNode;
  children?: ReactNode;
}) {
  const { threadId } = item;
  const url = "prUrl" in item && item.prUrl?.startsWith("https://") ? item.prUrl : null;
  const number = "prNumber" in item ? item.prNumber : null;
  const elapsed = now === undefined ? null : deliveryStageElapsed(at, now);
  return (
    <View className="flex-row items-stretch">
      <Pressable
        accessibilityRole={threadId ? "button" : "text"}
        accessibilityLabel={threadId ? `Open chat for ${item.title}` : undefined}
        disabled={!threadId}
        className="min-h-[52px] min-w-0 flex-1 flex-row gap-2.5 py-2.5 pr-1 pl-3.5 active:bg-secondary"
        onPress={() => {
          if (threadId) openChat(threadId);
        }}
      >
        <View className="h-5 justify-center">
          <SymbolView name={icon} size={14} tintColorClassName={tint} />
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          <Text
            numberOfLines={now === undefined ? undefined : 2}
            className="text-sm leading-5 font-t3-medium text-foreground"
          >
            {item.title}
          </Text>
          {children}
          <Text className="text-xs leading-4 tabular-nums text-foreground-muted">
            {meta}
            {` · ${elapsed ? `${elapsed} ago` : focusTime(at, true)}`}
          </Text>
        </View>
      </Pressable>
      {url ? (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`Open pull request${number === null ? "" : ` ${number}`}: ${item.title}`}
          className="min-w-[44px] flex-row items-center justify-center gap-1 px-2.5 active:opacity-60"
          onPress={() => void tryOpenWebLink(url, "pull-request")}
        >
          <SymbolView
            name={PullRequestGlyph.pullRequest}
            size={14}
            tintColorClassName="accent-foreground-muted"
          />
          {number === null ? null : (
            <Text className="text-xs tabular-nums text-foreground-muted">{`#${number}`}</Text>
          )}
        </Pressable>
      ) : null}
      {ask ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Ask Factory Manager about ${item.title}`}
          accessibilityState={{ disabled: ask.disabled }}
          disabled={ask.disabled}
          className={cn(
            "w-[44px] items-center justify-center active:opacity-60",
            ask.disabled && "opacity-40",
          )}
          onPress={() => ask.draft(formatDigestItemManagerPrompt(item))}
        >
          <SymbolView
            name="person.crop.circle"
            size={16}
            tintColorClassName="accent-foreground-muted"
          />
        </Pressable>
      ) : null}
    </View>
  );
}

/** One finished task as a receipt: what landed, where, and how it ended. */
export function ReceiptRow({
  item,
  ...links
}: RowLinks & { item: FactoryDigestShipped | FactoryDigestOp }) {
  const shipped = "reviewRounds" in item;
  const reason = "doneReason" in item ? item.doneReason?.trim() : null;
  return (
    <ReportRow
      {...links}
      item={item}
      icon="checkmark"
      tint={shipped ? toneTint.live : toneTint.neutral}
      at={item.doneAt}
      meta={
        <>
          <Text className={shipped ? toneText.live : toneText.neutral}>
            {outcomeName(item.doneOutcome)}
          </Text>
          {[
            "",
            item.repo,
            counted(item.turnsTotal, "turn"),
            "reviewRounds" in item && links.now === undefined
              ? counted(item.reviewRounds, "review round")
              : null,
          ]
            .filter((part) => part !== null)
            .join(" · ")}
        </>
      }
    >
      {reason ? (
        <Text
          numberOfLines={links.now === undefined ? 3 : 1}
          className="text-[13px] leading-[18px] text-foreground-muted"
        >
          {reason}
        </Text>
      ) : null}
    </ReportRow>
  );
}

/** Something that went wrong and is no longer waiting on an answer, or never was. */
export function MessRow({ mess, ...links }: RowLinks & { mess: FactoryDigestMess }) {
  // A rollback stopped the damage, so it reads amber beside a mess that is still open.
  const tone =
    mess.kind === "release_rollback" || mess.kind === "evict_main" ? "attention" : "critical";
  const broke = mess.whatBroke?.trim() || mess.messSummary?.trim();
  const facts = [
    ["What broke", broke],
    ["Blast radius", mess.blastRadius?.trim()],
  ] as const;
  return (
    <ReportRow
      {...links}
      item={mess}
      icon="exclamationmark.triangle"
      tint={toneTint[tone]}
      at={mess.occurredAt}
      meta={
        <>
          <Text className={cn("font-t3-medium", toneText[tone])}>{messName[mess.kind]}</Text>
          {mess.repo ? ` · ${mess.repo}` : ""}
        </>
      }
    >
      {facts.map(([label, value]) =>
        value ? (
          <Text
            key={label}
            numberOfLines={links.now === undefined ? undefined : 2}
            className="text-[13px] leading-[18px] text-foreground"
          >
            <Text className="text-foreground-muted">{`${label}: `}</Text>
            {value}
          </Text>
        ) : null,
      )}
    </ReportRow>
  );
}

/** Where the time went, as one bar and the numbers it stands for. */
export function FlowPulse({
  flow,
  compact = false,
}: {
  flow: FactoryDigestFlow;
  /** Two kinds of waiting on a person matter to the report. The summary adds them up. */
  compact?: boolean;
}) {
  if (flow.totalTrackedSeconds <= 0)
    return (
      <Text className="text-[13px] text-foreground-muted">No tracked time in this window.</Text>
    );
  const { necessary, avoidable } = flow.humanPauses;
  const active = {
    label: "Agents working",
    share: flow.activePct,
    fill: "bg-adaptive-emerald-700-300",
    pauses: null,
  };
  const other = {
    label: "Other waiting",
    share: flow.otherWaitPct,
    fill: "bg-foreground-muted/40",
    pauses: null,
  };
  const parts = compact
    ? [
        active,
        {
          label: "Waiting on you",
          share: flow.avoidableHumanWaitPct + flow.necessaryHumanWaitPct,
          fill: "bg-adaptive-amber-700-300",
          pauses: null,
        },
        other,
      ]
    : [
        active,
        {
          label: "Waiting on you, avoidable",
          share: flow.avoidableHumanWaitPct,
          fill: "bg-adaptive-amber-700-300",
          pauses: avoidable,
        },
        {
          label: "Waiting on you, needed",
          share: flow.necessaryHumanWaitPct,
          fill: "bg-adaptive-blue-600-400",
          pauses: necessary,
        },
        other,
      ];
  return (
    <View className="gap-2.5" accessibilityLabel="Where the time went">
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="h-2 flex-row gap-0.5 overflow-hidden rounded-full"
      >
        {parts.map(({ label, share, fill }) =>
          share > 0 ? <View key={label} className={fill} style={{ flex: share }} /> : null,
        )}
      </View>
      <View className={compact ? "flex-row justify-between gap-2" : "gap-1.5"}>
        {parts.map(({ label, share, fill, pauses }) => (
          <View
            key={label}
            className={compact ? "min-w-0 shrink gap-0.5" : "flex-row items-center gap-2"}
          >
            <View className="min-w-0 shrink flex-row items-center gap-1.5">
              <View className={cn("size-2 rounded-full", fill)} />
              <Text
                numberOfLines={1}
                className={cn(
                  "min-w-0 shrink text-foreground-muted",
                  compact ? "text-xs" : "text-[13px]",
                )}
              >
                {label}
              </Text>
            </View>
            <Text
              className={cn(
                "tabular-nums text-foreground",
                compact ? "pl-3.5 text-[15px] font-t3-bold" : "text-[13px] font-t3-bold",
              )}
            >
              {`${Math.round(share)}%`}
              {pauses === null ? null : (
                <Text className="font-normal text-foreground-muted">
                  {` · ${counted(pauses, "pause")}`}
                </Text>
              )}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}
