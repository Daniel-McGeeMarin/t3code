import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  focusTime,
  isActiveWatchItem,
  selectCustomerWatchHistory,
  type CustomerWatchItem,
} from "@t3tools/client-runtime/state/focus";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { cn } from "../../lib/cn";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentScope } from "../../state/session";
import { ConnectionStatusDot } from "../connection/ConnectionStatusDot";
import { TaskMarkdown } from "./TaskMarkdown";
import { useIncidentActions, type IncidentAction } from "./useIncidentActions";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

function DismissIncident({
  busy,
  onConfirm,
}: {
  busy: IncidentAction | null;
  onConfirm: () => void;
}) {
  const gt = useGT();
  const [confirm, setConfirm] = useState(false);
  return confirm ? (
    <>
      <Button
        label={gt`Cancel`}
        size="compact"
        tone="text"
        disabled={!!busy}
        onPress={() => setConfirm(false)}
      />
      <Button
        label={gt`Confirm false alarm`}
        tone="primary"
        size="compact"
        disabled={!!busy}
        onPress={() => {
          setConfirm(false);
          onConfirm();
        }}
      />
    </>
  ) : (
    <Button
      label={gt`Dismiss (false alarm)`}
      size="compact"
      tone="text"
      disabled={!!busy}
      loading={busy === "dismiss_incident"}
      onPress={() => setConfirm(true)}
    />
  );
}

function IncidentCard({ item }: { item: CustomerWatchItem }) {
  const gt = useGT();
  const navigation = useNavigation();
  const open = useOpenLinkedThread();
  const actions = useIncidentActions();
  const { incident, verdict, tone, stale, thread } = item;
  const environmentId = actions.environmentFor(item);
  const canStart = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperate = useEnvironmentScope(item.environmentId, AuthOrchestrationOperateScope);
  const canDismiss =
    canOperate &&
    !stale &&
    verdict === "needs_human" &&
    incident.state === "ESCALATED" &&
    incident.evidenceRev !== null &&
    !incident.closedAt &&
    incident.mitigations.every((m) => m.status === "failed" || m.status === "reverted");
  const patch = incident.hotpatch;
  const fixNodeId = patch?.wave2TodoId;
  const label =
    verdict === "needs_human"
      ? gt`Needs you`
      : verdict === "diagnosing"
        ? gt`Diagnosing`
        : verdict === "false_alarm"
          ? gt`False alarm`
          : verdict === "resolved"
            ? gt`Resolved`
            : patch?.active
              ? gt`Hotpatch active`
              : gt`Mitigated`;
  const impact = incident.impact || incident.whatBroke;
  return (
    <View className="gap-2 rounded-2xl border border-border bg-card p-3">
      <View className="gap-0.5">
        <Text className="text-sm font-t3-medium text-foreground">{incident.title}</Text>
        <View className="flex-row items-center gap-1">
          <ConnectionStatusDot
            state={
              tone === "red"
                ? "error"
                : tone === "amber"
                  ? "connecting"
                  : verdict === "false_alarm"
                    ? "available"
                    : "connected"
            }
            size={6}
            pulse={tone === "amber" && !stale}
          />
          <Text
            className={cn(
              "min-w-0 flex-1 text-xs text-foreground-muted",
              tone === "red" && "text-danger-foreground",
              tone === "amber" && "text-warning-foreground",
            )}
          >
            {label}
            {stale ? gt` · Last known` : null}
            {" · "}
            {focusTime(incident.closedAt ?? incident.updatedAt ?? incident.startedAt, true)}
          </Text>
        </View>
      </View>
      {impact ? <TaskMarkdown text={impact} /> : null}
      {patch ? (
        <Text className="text-xs text-foreground-muted">
          {patch.summary}
          {patch.active && patch.expiresAt
            ? " · " + gt`Expires ${{ time: focusTime(patch.expiresAt, true) }}`
            : null}
        </Text>
      ) : null}
      {actions.failure ? (
        <Text accessibilityLiveRegion="polite" className="text-xs text-danger-foreground">
          {actions.failure.action === "dismiss_incident"
            ? gt`Couldn’t dismiss incident`
            : gt`Couldn’t open incident chat`}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        <Button
          label={gt`Open chat`}
          icon="bubble.left"
          size="compact"
          loading={actions.busy === "incident_chat"}
          disabled={!!actions.busy || (!thread && (!canStart || stale))}
          onPress={() => (thread ? open(thread) : void actions.start(item, open))}
        />
        {fixNodeId ? (
          <Button
            label={gt`Open fix in Graph`}
            size="compact"
            tone="text"
            onPress={() =>
              navigation.navigate("TaskGraph", { environmentId, nodeId: fixNodeId, explicit: true })
            }
          />
        ) : null}
        {canDismiss ? (
          <DismissIncident
            key={item.environmentId}
            busy={actions.busy}
            onConfirm={() => void actions.dismiss(item)}
          />
        ) : null}
      </View>
    </View>
  );
}

export function CustomerWatchScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const servers = useAtomValue(focusEnvironment.servers);
  const all = selectCustomerWatchHistory(servers);
  const active = all.filter(isActiveWatchItem);
  const fresh = servers.some(
    (s) => s.status === "live" && s.board?.sources.pager.status === "fresh",
  );
  return (
    <View className="flex-1 bg-screen">
      <AppBar title={gt`Customer Watch`} onBack={() => navigation.goBack()} />
      <ScreenContent surface="canvas">
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
        >
          <View className="gap-5 p-4">
            {!fresh ? (
              <Text className="text-sm text-foreground-muted">
                {servers.some((s) => s.status === "loading")
                  ? gt`Loading incidents…`
                  : gt`Connect to a live server to verify incident status.`}
              </Text>
            ) : null}
            {(
              [
                [gt`Active`, active, gt`No active incidents`],
                [
                  gt`Recent · 24 hours`,
                  all.filter((item) => !isActiveWatchItem(item)),
                  gt`No recent incidents`,
                ],
              ] as const
            ).map(([title, items, empty]) => (
              <View key={title} className="gap-2">
                <View className="flex-row items-center gap-2">
                  <Text
                    accessibilityRole="header"
                    className="shrink text-sm font-t3-medium text-foreground"
                  >
                    {title}
                  </Text>
                  <Text className="text-xs text-foreground-muted">{items.length}</Text>
                </View>
                {fresh && !items.length ? (
                  <Text className="text-sm text-foreground-muted">{empty}</Text>
                ) : null}
                {items.map((item) => (
                  <IncidentCard
                    key={item.incident.generation + ":" + item.incident.evidenceRev}
                    item={item}
                  />
                ))}
              </View>
            ))}
          </View>
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
