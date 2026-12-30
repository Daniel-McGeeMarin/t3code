// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { formatDigestManagerPrompt } from "@t3tools/client-runtime/state/factory-board";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { FactoryDigest, FactoryDigestMess } from "@t3tools/contracts/factory";
import { useState, type ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { useDeadlinePassed } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";
import { factoryPanel, SectionHead } from "./factoryLook";
import {
  FlowPulse,
  MessRow,
  ReceiptRow,
  ReportWindowControl,
  type ReportWindow,
} from "./FactoryReport";

const COPY_FEEDBACK_DURATION_MS = 1200;

function Rows({ children }: { children: readonly ReactNode[] }) {
  return (
    <View className={factoryPanel}>
      {children.map((row, at) => (
        // oxlint-disable-next-line react/no-array-index-key -- The rows are keyed inside; this only draws the line between two.
        <View key={at} className={at ? "border-t border-border" : undefined}>
          {row}
        </View>
      ))}
    </View>
  );
}

function ReportSection({ title, rows }: { title: string; rows: readonly ReactNode[] }) {
  if (!rows.length) return null;
  return (
    <View>
      <SectionHead title={title} count={rows.length} />
      <Rows>{rows}</Rows>
    </View>
  );
}

function StructuredDigest({
  digest,
  renderOpenMess,
  ...links
}: {
  digest: FactoryDigest;
  renderOpenMess: ((mess: FactoryDigestMess) => ReactNode) | undefined;
} & Pick<Parameters<typeof ReceiptRow>[0], "openChat" | "ask">) {
  const { messesAndAlerts, shipped, completedOps, glanceTelemetry: glance } = digest;
  const messes = messesAndAlerts.map((mess) => ({
    mess,
    key: [mess.kind, mess.taskId ?? mess.prUrl ?? mess.title, mess.occurredAt].join(":"),
    open: renderOpenMess?.(mess) ?? null,
  }));
  const closed = messes.filter(({ open }) => open === null);
  return (
    <>
      <View className={cn(factoryPanel, "p-3.5")}>
        <FlowPulse flow={digest.flowEfficiency} />
      </View>
      {messes.length ? (
        <View className="gap-2">
          <SectionHead title="What went wrong" count={messes.length} />
          {messes.map(({ key, open }) => (open === null ? null : <View key={key}>{open}</View>))}
          {closed.length ? (
            <Rows>
              {closed.map(({ key, mess }) => (
                <MessRow key={key} mess={mess} {...links} />
              ))}
            </Rows>
          ) : null}
        </View>
      ) : null}
      {!messes.length && !shipped.length && !completedOps.length ? (
        <Text className="py-6 text-center text-sm text-foreground-muted">
          Nothing broke, shipped or finished in this window.
        </Text>
      ) : null}
      <ReportSection
        title="Shipped"
        rows={shipped.map((item) => (
          <ReceiptRow key={item.taskId} item={item} {...links} />
        ))}
      />
      <ReportSection
        title="Finished without shipping"
        rows={completedOps.map((item) => (
          <ReceiptRow key={item.taskId} item={item} {...links} />
        ))}
      />
      <Text className="px-1 text-xs tabular-nums text-foreground-muted">
        {`${glance.count} alerts sorted automatically${glance.p50Seconds === null ? "" : `, ${Math.round(glance.p50Seconds)}s each`}. ${glance.escalatedCount} became tasks.`}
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
        <ReportWindowControl value={windowHours} onChange={onWindowHours} />
        {digest ? (
          <>
            {query.error ? (
              <View className="gap-2">
                <Text accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">
                  {`Couldn’t refresh the report. ${query.error}`}
                </Text>
                <Button size="compact" label="Retry" onPress={query.refresh} />
              </View>
            ) : null}
            {asText ? (
              <View className="rounded-2xl border border-border bg-card p-3">
                <Text selectable className="font-mono text-xs leading-5 text-foreground">
                  {digest.plainText.trim() || "This report is empty."}
                </Text>
              </View>
            ) : (
              <StructuredDigest
                digest={digest}
                renderOpenMess={renderOpenMess}
                openChat={(threadId) => onOpenThread({ environmentId, threadId })}
                ask={{ disabled: askDisabled || askBusy, draft: onAskManager }}
              />
            )}
            <View className="gap-2">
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
            <Text className="text-center text-foreground-muted">Loading the report…</Text>
          </View>
        )}
      </View>
    </ScrollView>
  );
}
