// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import {
  deliveryPipelineSteps,
  deliveryStageElapsed,
  type DeliveryPipelineStep,
} from "@t3tools/client-runtime/state/factory-board";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { cn } from "../../../lib/cn";
import type { FactoryRun } from "../factoryRun";
import type { OwnedTask, SubmitFactoryAction } from "../FactoryTaskParts";
import { autonomyAction, taskAutonomy } from "../taskOwnership";
import { useVisibleSecondClock } from "../use-visible-second-clock";

/** Two wide halves, each with its icon. */
export function AstraAutonomySwitch({
  task,
  environmentId,
  busy,
  submit,
}: {
  task: OwnedTask;
  environmentId: EnvironmentId;
  busy: boolean;
  submit: SubmitFactoryAction;
}) {
  const owner = taskAutonomy(task);
  return (
    <View className="flex-row gap-1 rounded-xl bg-secondary p-1">
      {(["auto", "human"] as const).map((value) => {
        const selected = task.autonomy !== "unclassified" && value === owner;
        return (
          <Pressable
            key={value}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected, disabled: busy }}
            disabled={busy}
            className={cn(
              "min-h-[44px] flex-1 flex-row items-center justify-center gap-2 rounded-lg active:opacity-60",
              selected && "bg-card",
            )}
            onPress={() => {
              const input = autonomyAction(environmentId, task, value);
              if (input) void submit(input);
            }}
          >
            <SymbolView
              name={value === "auto" ? "robot" : "person.crop.circle"}
              size={16}
              tintColorClassName={
                selected && value === "auto"
                  ? "accent-adaptive-emerald-700-300"
                  : "accent-foreground-muted"
              }
            />
            <Text
              className={cn(
                "text-sm font-t3-medium",
                selected ? "text-foreground" : "text-foreground-muted",
              )}
            >
              {value === "auto" ? "Auto" : "Human"}
            </Text>
          </Pressable>
        );
      })}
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
      <View className="size-[18px] items-center justify-center rounded-full border-2 border-adaptive-emerald-700-300">
        <View className="size-2 rounded-full bg-adaptive-emerald-700-300" />
      </View>
    );
  return <View className="size-3.5 rounded-full border-2 border-foreground-muted/40" />;
}

/** The five shipping steps, top to bottom so the current one has room for its detail. */
export function AstraDeliveryPipeline({ task }: { task: FactoryRun }) {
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
                    step.status === "active" && "font-t3-bold text-adaptive-emerald-700-300",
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
