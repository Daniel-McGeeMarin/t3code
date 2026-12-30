// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import {
  deliveryPipelineSteps,
  taskProgress,
  type DeliveryPipelineStep,
} from "@t3tools/client-runtime/state/factory-board";
import { taskAutonomy } from "@t3tools/client-runtime/state/factory-overview";
import type { Task } from "@t3tools/client-runtime/state/task-graph";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { Elapsed, ToneDot } from "./factoryLook";
import type { FactoryRun } from "./factoryRun";
import { autonomyAction } from "./taskOwnership";
import type { useFactoryAction } from "./useFactoryAction";

export type OwnedTask = Pick<Task, "id" | "autonomy"> & Partial<Pick<Task, "mode" | "revision">>;
export type SubmitFactoryAction = ReturnType<typeof useFactoryAction>["submit"];

/** Who has a task, in words and one color, with the switch that hands it over. */
export function OwnerPanel({
  task,
  environmentId,
  stopped,
  editable,
  disabled,
  submit,
  compact = false,
}: {
  /** One line: whose it is, and the switch. */
  compact?: boolean;
  task: OwnedTask;
  environmentId: EnvironmentId;
  /** It waits for a person right now, whoever runs it. */
  stopped: boolean;
  editable: boolean;
  disabled: boolean;
  submit: SubmitFactoryAction;
}) {
  const auto = taskAutonomy(task) === "auto";
  const unsorted = task.autonomy === "unclassified";
  const icon: AppSymbolName = stopped
    ? "exclamationmark.triangle"
    : auto
      ? "robot"
      : "person.crop.circle";
  const title = stopped ? "Needs you" : unsorted ? "Not sorted yet" : auto ? "Autonomous" : "Yours";
  const body = stopped
    ? auto
      ? "Stopped to ask you"
      : "Waiting for you"
    : unsorted
      ? "Choose who runs it"
      : auto
        ? "Runs without you"
        : "You move it";
  return (
    <View
      className={cn(
        "flex-row items-center",
        compact ? "gap-2 px-1" : "gap-3 rounded-2xl border border-border bg-card py-2 pr-2 pl-3",
      )}
    >
      <View
        className={cn(
          "items-center justify-center",
          compact ? "size-7 rounded-lg" : "size-9 rounded-xl",
          stopped
            ? "bg-adaptive-amber-700-300/15"
            : auto
              ? "bg-adaptive-emerald-700-300/15"
              : "bg-secondary",
        )}
      >
        <SymbolView
          name={icon}
          size={compact ? 15 : 18}
          tintColorClassName={
            stopped
              ? "accent-adaptive-amber-700-300"
              : auto
                ? "accent-adaptive-emerald-700-300"
                : "accent-foreground"
          }
        />
      </View>
      <View className="min-w-0 flex-1">
        <Text numberOfLines={1} className="text-[15px] leading-5 font-t3-bold text-foreground">
          {title}
        </Text>
        {compact ? null : <Text className="text-xs leading-4 text-foreground-muted">{body}</Text>}
      </View>
      {editable ? (
        <SegmentedControl<"auto" | "human" | "unsorted">
          className={cn("w-[136px]", disabled && "opacity-50")}
          options={[
            { value: "auto", label: "Auto", accessibilityLabel: "Auto: the Factory runs it" },
            { value: "human", label: "Human", accessibilityLabel: "Human: it waits for you" },
          ]}
          selected={unsorted ? "unsorted" : auto ? "auto" : "human"}
          onSelect={(next) => {
            if (disabled || next === "unsorted") return;
            const input = autonomyAction(environmentId, task, next);
            if (input) void submit(input);
          }}
        />
      ) : null}
    </View>
  );
}

/** What is happening to a task right now, in one sentence. The graph below it has the rest. */
export function ProgressLine({
  task,
  blockers = 0,
}: {
  task: FactoryRun;
  blockers?: number | undefined;
}) {
  const { headline, tone, since } = taskProgress(task, blockers);
  return (
    <View className="flex-row items-start gap-2.5 px-1">
      <View className="h-[22px] justify-center">
        <ToneDot tone={tone} />
      </View>
      <Text className="min-w-0 flex-1 text-base leading-[22px] font-t3-medium text-foreground">
        {headline}
      </Text>
      {since ? <Elapsed at={since} className="leading-[22px]" /> : null}
    </View>
  );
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
        size={20}
        tintColorClassName="accent-adaptive-emerald-700-300"
      />
    );
  if (status === "paused")
    return (
      <SymbolView
        name="exclamationmark.triangle"
        size={18}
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

/** The five shipping steps from review to live, with what the current one is doing. */
export function DeliveryRail({ task }: { task: FactoryRun }) {
  const steps = deliveryPipelineSteps(task);
  // Without a delivery signal every step is pending, which says nothing the target line doesn't.
  if (steps.every((step) => step.status === "pending")) return null;
  // A paused release holds its clock on the paused step, not on the dev step still rolling.
  const current =
    steps.find((step) => step.status === "paused") ??
    steps.find((step) => step.status === "active");
  const enteredAt = task.delivery?.stageEnteredAt;
  const reached = (at: number) => {
    const status = steps[at]?.status;
    return status !== undefined && status !== "pending";
  };
  return (
    <View className="gap-2.5 rounded-2xl border border-border bg-card px-1.5 py-3">
      <View className="flex-row">
        {steps.map((step, at) => (
          <View
            key={step.key}
            accessible
            accessibilityLabel={`${step.label}, ${stepStatusName[step.status]}`}
            className={cn(
              "min-w-0 flex-1 items-center gap-1.5",
              step.beyondTarget && step.status === "pending" && "opacity-50",
            )}
          >
            <View className="h-5 w-full flex-row items-center">
              <View
                className={cn(
                  "h-0.5 flex-1",
                  at === 0
                    ? "bg-transparent"
                    : reached(at)
                      ? "bg-adaptive-emerald-700-300/60"
                      : "bg-border",
                )}
              />
              <View className="w-6 items-center">
                <StepMark status={step.status} />
              </View>
              <View
                className={cn(
                  "h-0.5 flex-1",
                  at === steps.length - 1
                    ? "bg-transparent"
                    : reached(at + 1)
                      ? "bg-adaptive-emerald-700-300/60"
                      : "bg-border",
                )}
              />
            </View>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
              className={cn(
                "text-center text-xs",
                step.status === "active"
                  ? "font-t3-bold text-foreground"
                  : step.status === "paused"
                    ? "font-t3-bold text-adaptive-amber-700-300"
                    : step.status === "completed"
                      ? "text-foreground"
                      : "text-foreground-muted",
              )}
            >
              {step.label}
            </Text>
          </View>
        ))}
      </View>
      {current && (current.detail || enteredAt) ? (
        <View className="flex-row items-baseline gap-2 border-t border-border px-2 pt-2.5">
          <Text className="min-w-0 flex-1 text-[13px] leading-[18px] text-foreground-muted">
            {current.detail && current.status === "active"
              ? current.detail
              : `${current.label}: ${stepStatusName[current.status].toLowerCase()}`}
          </Text>
          {enteredAt ? (
            <View className="flex-row gap-1">
              <Text className="text-xs text-foreground-muted">In stage</Text>
              <Elapsed at={enteredAt} />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
