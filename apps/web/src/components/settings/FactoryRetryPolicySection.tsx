import type { FactoryAgentRetryPolicy } from "@t3tools/contracts/factory";
import { PlusIcon, XIcon } from "lucide-react";
import { T, useGT } from "gt-react";

import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";
import { Switch } from "../ui/switch";
import { Toggle } from "../ui/toggle";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import {
  FACTORY_BACKOFF_MAX_SECONDS,
  FACTORY_BACKOFF_MAX_STEPS,
  FACTORY_BACKOFF_MIN_SECONDS,
  FACTORY_BREAKER_THRESHOLD_MAX,
  FACTORY_BREAKER_THRESHOLD_MIN,
  FACTORY_SKIP_BACKOFF_CLASSES,
  formatDurationSeconds,
  parseDurationSeconds,
  toggleFactorySkipBackoffClass,
  type FactoryConfigIssues,
} from "./FactorySettingsPanel.logic";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function DurationInput({
  seconds,
  label,
  invalid,
  disabled,
  onCommit,
}: {
  readonly seconds: number;
  readonly label: string;
  readonly invalid: boolean;
  readonly disabled: boolean;
  readonly onCommit: (seconds: number) => void;
}) {
  return (
    <DraftInput
      size="sm"
      className="w-20"
      aria-label={label}
      aria-invalid={invalid || undefined}
      disabled={disabled}
      inputMode="text"
      autoComplete="off"
      spellCheck={false}
      value={formatDurationSeconds(seconds)}
      // Text that is not a duration is dropped, and the field shows the saved wait again.
      onCommit={(text) => {
        const parsed = parseDurationSeconds(text);
        if (parsed !== null) onCommit(parsed);
      }}
    />
  );
}

function issueStatus(issue: string | null) {
  return issue === null ? null : (
    <span role="alert" className="text-destructive-foreground">
      {issue}
    </span>
  );
}

export function FactoryRetryPolicySection({
  id,
  policy,
  issues,
  disabled,
  onChange,
}: {
  readonly id: string;
  readonly policy: FactoryAgentRetryPolicy;
  readonly issues: Pick<FactoryConfigIssues, "backoff" | "threshold" | "cooldown">;
  readonly disabled: boolean;
  readonly onChange: (patch: Partial<FactoryAgentRetryPolicy>) => void;
}) {
  const gt = useGT();
  const waits = policy.backoff_seconds;
  const failureClassLabel = (failureClass: string) =>
    failureClass === "usage_limit"
      ? gt`Usage limits`
      : failureClass === "permission_error"
        ? gt`Permission errors`
        : failureClass === "validation_error"
          ? gt`Validation errors`
          : failureClass === "content_refusal"
            ? gt`Content refusals`
            : failureClass;
  const failureClasses = [
    ...FACTORY_SKIP_BACKOFF_CLASSES,
    ...policy.skip_backoff_on.filter(
      (failureClass) =>
        !(FACTORY_SKIP_BACKOFF_CLASSES as ReadonlyArray<string>).includes(failureClass),
    ),
  ];
  const addWait = () => {
    const last = waits.at(-1);
    const next =
      last === undefined
        ? 30
        : Math.min(FACTORY_BACKOFF_MAX_SECONDS, Math.max(FACTORY_BACKOFF_MIN_SECONDS, last * 2));
    onChange({ backoff_seconds: [...waits, next] });
  };

  return (
    <SettingsSection
      id={id}
      title={gt`Retry and failover`}
      description={gt`What the Factory does when a turn fails on its model.`}
    >
      <SettingsRow
        title={gt`Retry waits`}
        description={gt`How long a failed turn waits before each retry on the same model. When the waits run out, it moves to the next fallback. Use durations such as 30s, 5m or 1h.`}
        status={issueStatus(issues.backoff)}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-2.5 pb-2">
          {waits.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              <T>No waits. A failed turn moves to the next fallback right away.</T>
            </span>
          ) : (
            <ol
              className="flex flex-wrap items-center gap-x-3 gap-y-2"
              aria-label={gt`Retry waits`}
            >
              {waits.map((seconds, index) => {
                const position = index + 1;
                return (
                  // oxlint-disable-next-line react/no-array-index-key -- waits are an ordered list of plain numbers, and two may be equal
                  <li key={index} className="flex items-center gap-1">
                    <span aria-hidden className="w-3 text-xs text-muted-foreground tabular-nums">
                      {position}
                    </span>
                    <DurationInput
                      seconds={seconds}
                      label={gt`Retry wait ${{ position }}`}
                      invalid={
                        seconds < FACTORY_BACKOFF_MIN_SECONDS ||
                        seconds > FACTORY_BACKOFF_MAX_SECONDS
                      }
                      disabled={disabled}
                      onCommit={(next) =>
                        onChange({
                          backoff_seconds: waits.map((wait, at) => (at === index ? next : wait)),
                        })
                      }
                    />
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt`Remove retry wait ${{ position }}`}
                      disabled={disabled}
                      onClick={() =>
                        onChange({ backoff_seconds: waits.filter((_, at) => at !== index) })
                      }
                    >
                      <XIcon />
                    </Button>
                  </li>
                );
              })}
            </ol>
          )}
          <Button
            size="xs"
            variant="outline"
            disabled={disabled || waits.length >= FACTORY_BACKOFF_MAX_STEPS}
            onClick={addWait}
          >
            <PlusIcon />
            <T>Add wait</T>
          </Button>
        </div>
      </SettingsRow>
      <SettingsRow
        title={gt`Fail over without waiting`}
        description={gt`Failures a retry on the same model cannot fix. They skip the waits and move to the next fallback at once.`}
        control={
          <div
            role="group"
            aria-label={gt`Fail over without waiting`}
            className="flex flex-wrap items-center gap-1.5 @min-[32rem]/settings-row:justify-end"
          >
            {failureClasses.map((failureClass) => (
              <Toggle
                key={failureClass}
                variant="outline"
                size="xs"
                disabled={disabled}
                pressed={policy.skip_backoff_on.includes(failureClass)}
                onPressedChange={(pressed) =>
                  onChange({
                    skip_backoff_on: toggleFactorySkipBackoffClass(
                      policy.skip_backoff_on,
                      failureClass,
                      pressed,
                    ),
                  })
                }
              >
                <span className="px-1 text-xs">{failureClassLabel(failureClass)}</span>
              </Toggle>
            ))}
          </div>
        }
      />
      <SettingsRow
        title={gt`Fall back to normal speed`}
        description={gt`Automatically drop priority speed to normal when the fast tier is unavailable, instead of failing the turn.`}
        control={
          <Switch
            aria-label={gt`Fall back to normal speed`}
            disabled={disabled}
            checked={policy.downgrade_priority_on_speed_unavailable}
            onCheckedChange={(checked) =>
              onChange({ downgrade_priority_on_speed_unavailable: checked })
            }
          />
        }
      />
      <SettingsRow
        title={gt`Breaker threshold`}
        description={gt`Failures in a row before the Factory stops routing turns to a model.`}
        status={issueStatus(issues.threshold)}
        control={
          <NumberField
            size="sm"
            className="w-32"
            disabled={disabled}
            min={FACTORY_BREAKER_THRESHOLD_MIN}
            max={FACTORY_BREAKER_THRESHOLD_MAX}
            step={1}
            value={policy.circuit_breaker_threshold}
            onValueChange={(value) => {
              if (value !== null) onChange({ circuit_breaker_threshold: Math.round(value) });
            }}
          >
            <NumberFieldGroup>
              <NumberFieldDecrement aria-label={gt`Decrease breaker threshold`} />
              <NumberFieldInput
                aria-label={gt`Breaker threshold`}
                onKeyDown={commitNumberFieldOnEnter}
              />
              <NumberFieldIncrement aria-label={gt`Increase breaker threshold`} />
            </NumberFieldGroup>
          </NumberField>
        }
      />
      <SettingsRow
        title={gt`Breaker cooldown`}
        description={gt`How long a tripped model is skipped before the Factory routes to it again. Between 30s and 24h.`}
        status={issueStatus(issues.cooldown)}
        control={
          <DurationInput
            seconds={policy.circuit_breaker_cooldown_seconds}
            label={gt`Breaker cooldown`}
            invalid={issues.cooldown !== null}
            disabled={disabled}
            onCommit={(seconds) => onChange({ circuit_breaker_cooldown_seconds: seconds })}
          />
        }
      />
    </SettingsSection>
  );
}
