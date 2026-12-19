import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  alarmLabel,
  fleetEmergencies,
  fleetOverrides,
  overrideMutations,
} from "@t3tools/client-runtime/state/factory-board";
import type {
  EnvironmentId,
  FactoryFounderOverride,
  FactoryTaskSnapshot,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { focusEnvironment } from "../../state/focus";
import { TurnProgress } from "./FactoryTurns";
import { useFactoryAction } from "./useFactoryAction";
import { useVisibleSecondClock } from "./use-visible-second-clock";

function Alarm({ task }: { task: FactoryTaskSnapshot }) {
  const now = useVisibleSecondClock(task.alarmState === "armed");
  const label = alarmLabel(task, now);
  return label ? (
    <Text className="shrink text-xs font-t3-medium tabular-nums text-danger-foreground">
      {label}
    </Text>
  ) : null;
}

function Emergency({
  environmentId,
  task,
  close,
}: {
  environmentId: EnvironmentId;
  task: FactoryTaskSnapshot;
  close: () => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { busy, readOnly, submit } = useFactoryAction(environmentId);
  return (
    <View className="gap-2 border-b border-border pb-4">
      <Pressable
        accessibilityRole="button"
        accessibilityHint={gt`Open in Factory`}
        className="min-h-[44px] gap-2 active:opacity-60"
        onPress={() => {
          close();
          navigation.navigate("TaskGraph", { environmentId, nodeId: task.id, explicit: true });
        }}
      >
        <View className="flex-row items-center gap-2">
          <Text className="min-w-0 flex-1 text-base font-t3-bold">{task.title}</Text>
          <SymbolView name="chevron.right" size={15} tintColorClassName="accent-foreground-muted" />
        </View>
        <View className="flex-row flex-wrap items-center gap-2">
          <TurnProgress task={task} />
          <Alarm task={task} />
        </View>
      </Pressable>
      {!readOnly ? (
        <Button
          label={gt`Dismiss`}
          tone="secondary"
          size="compact"
          loading={busy}
          accessibilityLabel={gt`Dismiss alert for ${{ title: task.title }}`}
          onPress={() =>
            Dialog.confirm({
              title: gt`Dismiss this emergency alert?`,
              message: gt`This clears the alert only. The task keeps its current state.`,
              confirmText: gt`Dismiss`,
              onConfirm: () =>
                void submit({ environmentId, action: "dismiss_emergency", taskId: task.id }),
            })
          }
        />
      ) : null}
    </View>
  );
}

function Override({
  environmentId,
  override,
}: {
  environmentId: EnvironmentId;
  override: FactoryFounderOverride;
}) {
  const gt = useGT();
  const { busy, readOnly, submit } = useFactoryAction(environmentId);
  const overrideId = override.id;
  const answer = (decision: "approve" | "reject") => {
    if (!overrideId) return;
    Dialog.confirm({
      title: decision === "approve" ? gt`Approve this override?` : gt`Reject this override?`,
      message: override.reason,
      confirmText: decision === "approve" ? gt`Approve` : gt`Reject`,
      onConfirm: () =>
        void submit({ environmentId, action: "resolve_override", overrideId, decision }),
    });
  };
  return (
    <View className="gap-3 border-b border-border pb-4">
      <Text selectable className="text-base font-t3-medium">
        {override.reason || gt`Founder override`}
      </Text>
      {overrideMutations(override).map(({ verb, fields }) => (
        <View
          key={`${verb}:${fields.map(([k, v]) => `${k}=${v}`).join("|")}`}
          className="gap-1 rounded-xl bg-secondary p-3"
        >
          <Text selectable className="text-sm font-t3-bold">
            {verb}
          </Text>
          {fields.map(([key, value]) => (
            <Text key={key} selectable className="text-sm leading-5">
              <Text className="text-foreground-muted">{key} · </Text>
              {value}
            </Text>
          ))}
        </View>
      ))}
      {!readOnly && overrideId ? (
        <View className="flex-row flex-wrap gap-2">
          <Button label={gt`Reject`} disabled={busy} onPress={() => answer("reject")} />
          <Button
            label={gt`Approve`}
            tone="primary"
            disabled={busy || !override.actions.length}
            onPress={() => answer("approve")}
          />
        </View>
      ) : (
        <Text className="text-sm text-foreground-muted">{gt`Read only`}</Text>
      )}
    </View>
  );
}

export function FactoryHud() {
  const gt = useGT();
  const servers = useAtomValue(focusEnvironment.servers);
  const emergencies = fleetEmergencies(servers);
  const overrides = fleetOverrides(servers);
  const [show, setShow] = useState<"emergency" | "override" | null>(null);
  const close = () => setShow(null);
  const first = emergencies[0]?.task;
  if (show === "emergency" ? !first : show === "override" && !overrides.length) close();
  if (!first && !overrides.length) return null;
  const emergency = gt`Factory emergency`;
  const approval = gt`Founder override`;
  return (
    <View className="gap-1 px-3 pb-1">
      {first ? (
        <Pressable
          accessibilityRole="button"
          className="min-h-[48px] flex-row items-center gap-2 rounded-xl bg-danger-foreground/10 px-3 py-1.5 active:opacity-60"
          onPress={() => setShow("emergency")}
        >
          <SymbolView
            name="exclamationmark.triangle"
            size={17}
            tintColorClassName="accent-danger-foreground"
          />
          <View className="min-w-0 flex-1">
            <View className="flex-row flex-wrap items-center gap-x-2">
              <Text className="text-xs font-t3-bold text-danger-foreground">
                {emergency} · {emergencies.length}
              </Text>
              <Alarm task={first} />
            </View>
            <Text numberOfLines={1} className="text-sm font-t3-medium">
              {first.title}
            </Text>
          </View>
          <SymbolView
            name="chevron.right"
            size={14}
            tintColorClassName="accent-danger-foreground"
          />
        </Pressable>
      ) : null}
      {overrides.length ? (
        <Pressable
          accessibilityRole="button"
          className="min-h-[44px] flex-row items-center gap-2 rounded-xl bg-adaptive-amber-700-300/10 px-3 active:opacity-60"
          onPress={() => setShow("override")}
        >
          <SymbolView
            name="exclamationmark.shield"
            size={17}
            tintColorClassName="accent-adaptive-amber-700-300"
          />
          <Text className="flex-1 text-sm font-t3-medium text-adaptive-amber-700-300">
            {approval} · {overrides.length}
          </Text>
          <SymbolView
            name="chevron.right"
            size={14}
            tintColorClassName="accent-adaptive-amber-700-300"
          />
        </Pressable>
      ) : null}
      {show ? (
        <Sheet title={show === "emergency" ? emergency : approval} onClose={close}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="gap-4 px-5 pt-3 pb-10"
          >
            {show === "emergency"
              ? emergencies.map((entry) => (
                  <Emergency key={entry.task.id} {...entry} close={close} />
                ))
              : overrides.map((entry, index) => (
                  <Override key={entry.override.id ?? index} {...entry} />
                ))}
          </ScrollView>
        </Sheet>
      ) : null}
    </View>
  );
}
