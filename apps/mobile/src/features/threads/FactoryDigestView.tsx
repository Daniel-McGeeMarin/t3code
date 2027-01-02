// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { LegendList } from "@legendapp/list/react-native";
import { formatDigestManagerPrompt } from "@t3tools/client-runtime/state/factory-board";
import { focusTime } from "@t3tools/client-runtime/state/focus";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  FactoryDigest,
  FactoryDigestMess,
  FactoryDigestOp,
  FactoryDigestShipped,
} from "@t3tools/contracts/factory";
import { useState, type ReactNode } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { useDeadlinePassed } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";
import { factoryPanel, SectionHead } from "./factoryLook";
import { panelRow } from "./FactoryPageTabs";
import {
  FlowPulse,
  MessRow,
  ReceiptRow,
  ReportWindowControl,
  type ReportWindow,
} from "./FactoryReport";

const COPY_FEEDBACK_DURATION_MS = 1200;

type DigestRow = { readonly key: string } & (
  | { readonly kind: "flow" | "empty" | "glance" | "text" }
  | { readonly kind: "head"; readonly title: string; readonly count: number }
  | { readonly kind: "open"; readonly card: ReactNode }
  | {
      readonly kind: "mess";
      readonly mess: FactoryDigestMess;
      readonly at: number;
      readonly count: number;
    }
  | {
      readonly kind: "receipt";
      readonly item: FactoryDigestShipped | FactoryDigestOp;
      readonly at: number;
      readonly count: number;
    }
);

/** The report as one flat list: a heading and its rows for each part that has any. */
function digestRows(
  digest: FactoryDigest,
  renderOpenMess: ((mess: FactoryDigestMess) => ReactNode) | undefined,
): readonly DigestRow[] {
  const { messesAndAlerts, shipped, completedOps } = digest;
  const messes = messesAndAlerts.map((mess) => ({
    mess,
    key: ["mess", mess.kind, mess.taskId ?? mess.prUrl ?? mess.title, mess.occurredAt].join(":"),
    // Only a mess report stops for an answer. A rollback or an emergency is over, or has its room.
    card: mess.kind === "mess_report" ? (renderOpenMess?.(mess) ?? null) : null,
  }));
  const open = messes.filter(({ card }) => card !== null);
  const closed = messes.filter(({ card }) => card === null);
  const receipts = (
    name: string,
    title: string,
    items: readonly (FactoryDigestShipped | FactoryDigestOp)[],
  ): readonly DigestRow[] =>
    items.length
      ? [
          { kind: "head", key: `head:${name}`, title, count: items.length },
          ...items.map((item, at): DigestRow => ({
            kind: "receipt",
            key: `${name}:${item.taskId}`,
            item,
            at,
            count: items.length,
          })),
        ]
      : [];
  return [
    { kind: "flow", key: "flow" },
    ...(messes.length
      ? [
          {
            kind: "head" as const,
            key: "head:messes",
            title: "What went wrong",
            count: messes.length,
          },
        ]
      : []),
    ...open.map(({ key, card }): DigestRow => ({ kind: "open", key, card })),
    ...closed.map(({ key, mess }, at): DigestRow => ({
      kind: "mess",
      key,
      mess,
      at,
      count: closed.length,
    })),
    ...(messes.length || shipped.length || completedOps.length
      ? []
      : [{ kind: "empty" as const, key: "empty" }]),
    ...receipts("shipped", "Shipped", shipped),
    ...receipts("ops", "Finished without shipping", completedOps),
    { kind: "glance", key: "glance" },
  ];
}

const textRows: readonly DigestRow[] = [{ kind: "text", key: "text" }];
const noRows: readonly DigestRow[] = [];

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

/** The full report: where the time went, what broke, what shipped and what else finished. */
export function FactoryDigestView({
  environmentId,
  askBusy = false,
  askDisabled = false,
  onAskManager,
  onOpenThread,
  windowHours,
  onWindowHours,
  renderOpenMess,
}: {
  readonly environmentId: EnvironmentId;
  readonly windowHours: ReportWindow;
  readonly onWindowHours: (hours: ReportWindow) => void;
  /** A mess that still waits for its answer takes it here. Null for one that is settled. */
  readonly renderOpenMess?: ((mess: FactoryDigestMess) => ReactNode) | undefined;
  /** The Factory Manager chat is still loading or starting. */
  readonly askBusy?: boolean;
  readonly askDisabled?: boolean;
  readonly onAskManager: (draft: string) => void;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
}) {
  const insets = useSafeAreaInsets();
  const [asText, setAsText] = useState(false);
  const query = useEnvironmentQuery(
    focusEnvironment.digest({ environmentId, input: { windowHours } }),
  );
  const digest = query.data;
  const links = {
    openChat: (threadId: Parameters<Parameters<typeof ReceiptRow>[0]["openChat"]>[0]) =>
      onOpenThread({ environmentId, threadId }),
    ask: { disabled: askDisabled || askBusy, draft: onAskManager },
  };
  const rows = !digest ? noRows : asText ? textRows : digestRows(digest, renderOpenMess);
  return (
    <LegendList
      data={rows}
      extraData={{ digest, askBusy, askDisabled, asText }}
      keyExtractor={(row) => row.key}
      getItemType={(row) => row.kind}
      estimatedItemSize={88}
      renderScrollComponent={Platform.OS === "ios" ? NativeScrollView : undefined}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 24 }}
      refreshControl={
        <RefreshControl refreshing={digest !== null && query.isPending} onRefresh={query.refresh} />
      }
      ListHeaderComponent={
        <View className="gap-3 pb-4">
          <ReportWindowControl value={windowHours} onChange={onWindowHours} />
          {digest ? (
            <Text className="px-1 text-xs tabular-nums text-foreground-muted">
              {`As of ${focusTime(digest.generatedAt, true)}${query.isPending ? ". Refreshing…" : ""}`}
            </Text>
          ) : null}
          {digest && query.error ? (
            <View className="gap-2">
              <Text accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">
                {`Couldn’t refresh the report. ${query.error}`}
              </Text>
              <Button size="compact" label="Retry" onPress={query.refresh} />
            </View>
          ) : null}
        </View>
      }
      ListEmptyComponent={
        query.error ? (
          <View className="items-center gap-3 py-10">
            <Text accessibilityLiveRegion="polite" className="text-center text-foreground-muted">
              {query.error}
            </Text>
            <Button label="Retry" onPress={query.refresh} />
          </View>
        ) : (
          <View className="items-center gap-3 py-10">
            <AppActivityIndicator />
            <Text className="text-center text-foreground-muted">Loading the report…</Text>
          </View>
        )
      }
      ListFooterComponent={
        digest ? (
          <View className="gap-2 pt-4">
            <Button
              fullWidth
              icon="person.crop.circle"
              label="Ask Factory Manager"
              accessibilityHint="Adds this report to the Factory Manager chat as a draft"
              loading={askBusy}
              disabled={askDisabled}
              onPress={() => onAskManager(formatDigestManagerPrompt(digest))}
            />
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                icon={asText ? "list.bullet.indent" : "text.alignleft"}
                label={asText ? "View as list" : "View as text"}
                onPress={() => setAsText(!asText)}
              />
              <CopyDigestButton text={digest.plainText} />
            </View>
          </View>
        ) : null
      }
      renderItem={({ item }) => {
        if (!digest) return null;
        const glance = digest.glanceTelemetry;
        switch (item.kind) {
          case "flow":
            return (
              <View className={cn(factoryPanel, "p-3.5")}>
                <FlowPulse flow={digest.flowEfficiency} />
              </View>
            );
          case "head":
            return (
              <View className="pt-4">
                <SectionHead title={item.title} count={item.count} />
              </View>
            );
          case "open":
            return <View className="pb-2">{item.card}</View>;
          case "mess":
            return (
              <View className={panelRow(item.at, item.count)}>
                <MessRow mess={item.mess} {...links} />
              </View>
            );
          case "receipt":
            return (
              <View className={panelRow(item.at, item.count)}>
                <ReceiptRow item={item.item} {...links} />
              </View>
            );
          case "empty":
            return (
              <Text className="py-6 text-center text-sm text-foreground-muted">
                Nothing broke, shipped or finished in this window.
              </Text>
            );
          case "glance":
            return (
              <Text className="px-1 pt-4 text-xs tabular-nums text-foreground-muted">
                {`${glance.count} alerts sorted automatically${glance.p50Seconds === null ? "" : `, ${Math.round(glance.p50Seconds)}s each`}. ${glance.escalatedCount} became tasks.`}
              </Text>
            );
          case "text":
            return (
              <View className="rounded-2xl border border-border bg-card p-3">
                <Text selectable className="font-mono text-xs leading-5 text-foreground">
                  {digest.plainText.trim() || "This report is empty."}
                </Text>
              </View>
            );
        }
      }}
    />
  );
}
